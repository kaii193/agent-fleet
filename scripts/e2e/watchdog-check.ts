// A developer stuck while its run is still going is ended and the task goes on with a new session;
// a task waiting to be tried again is tried without the sweep; an agent a crashed daemon left
// running is ended before its task goes on; a task that could only wait for a person once it runs
// waits at intake instead (docs/design/phase-3-finish-or-stop.md, N3 N4 N6 and the handover gate).
// Real git, fake agents and a clock the check moves forward. Run: node scripts/e2e/watchdog-check.ts
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentProfile, AntiStuckSettings, Run, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-watchdog-check");
const DEADLINE_MS = 120_000;
const MINUTE = 60_000;
process.env.AGENT_FLEET_GH = join(ROOT, "scripts", "e2e", "fake-gh.mjs");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const log = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const results: boolean[] = [];
const check = (name: string, passed: boolean, detail = "") => {
  results.push(passed);
  log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

function makeRepo(name: string): string {
  const seed = join(WORK, `${name}-seed`);
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n");
  writeFileSync(join(seed, "gate.mjs"), `console.log("All checks passed");\n`);
  git(seed, "add", "-A");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return seed;
}

const repos = { app: makeRepo("app"), quiet: makeRepo("quiet") };
const projects = Object.entries(repos).map(([name, repoPath], index) => ({ id: `p${index + 1}`, name, repoPath }));
const agents: AgentProfile[] = [
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: projects.map((project) => project.id), commandAllowlist: ["*"] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "supervisor", name: "Supervisor", role: "supervise", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [{ id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] }];
const settings = (projectId: string, antiStuck: Partial<AntiStuckSettings> = {}) => ({
  projectId,
  linkPaths: [],
  setupCommands: [],
  gates: ["node gate.mjs"],
  reviewRounds: 20,
  landing: "local" as const,
  targetBranch: "main",
  allowedTargetBranches: [],
  mergeMethod: "squash" as const,
  testAccounts: [],
  antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, ...antiStuck },
});

// The fake developers. Each title's first round gets stuck in its own way; later rounds finish.
type Emit = (event: RunEvent) => void;
interface Live {
  emit: Emit;
  finish: (text: string) => void;
}
const live = new Map<string, Live>();
// What the fake supervisor finds at intake, by task title.
const FEATURE_CHECK = `node -e "process.exit(require('fs').existsSync('feature.txt') ? 0 : 1)"`;
const specOf: Record<string, string> = { "Contradicts its acceptance": "c1 asks for the price with VAT, but the acceptance command checks it without VAT: which one is right?" };
const proofsOf: Record<string, string> = {
  "Proof already passes": "Proof 1: `node gate.mjs`",
  "Proof fails as it should": `Proof 1: \`${FEATURE_CHECK}\``,
  "No way to prove": "Proof 1: none",
  "Checked by hand": "Proof 1: none",
};
const diagnosed = new Set<string>();
const supervised: string[] = [];
const devRounds = new Map<string, number>();
const devTexts = new Map<string, string[]>();
const failingCall = (emit: Emit, index: number) => {
  emit({ kind: "tool-call", toolUseId: `c${index}`, toolName: "Bash", inputSummary: JSON.stringify({ command: "npm test" }) });
  emit({ kind: "tool-result", toolUseId: `c${index}`, isError: true, summary: "Error: Cannot find module './feature'\n    at Module._resolveFilename" });
};
const stuckFirstRound: Record<string, (emit: Emit, worktree: string, finish: (text: string) => void, exit: (exit: ClaudeRunExit, result: RunEvent | null) => void) => void> = {
  "Loops on one error": (emit, worktree) => {
    emit({ kind: "tool-call", toolUseId: "w1", toolName: "Write", inputSummary: JSON.stringify({ file_path: join(worktree, "feature.txt") }) });
    writeFileSync(join(worktree, "feature.txt"), "half writ");
    emit({ kind: "tool-result", toolUseId: "w1", isError: false, summary: "ok" });
    for (let index = 0; index < 6; index += 1) failingCall(emit, index);
  },
  "Changes without getting closer": (emit) => {
    emit({ kind: "tool-call", toolUseId: "t1", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) });
    emit({ kind: "tool-result", toolUseId: "t1", isError: true, summary: "FAIL src/price.test.ts\nTests: 3 failed, 2 passed" });
  },
  "Flips between two versions": (emit) => {
    emit({ kind: "tool-call", toolUseId: "t1", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) });
    emit({ kind: "tool-result", toolUseId: "t1", isError: true, summary: "FAIL src/price.test.ts\nTests: 1 failed, 4 passed" });
  },
  "Gets closer slowly": (emit) => {
    emit({ kind: "tool-call", toolUseId: "t1", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) });
    emit({ kind: "tool-result", toolUseId: "t1", isError: true, summary: "src/price.ts(3,1): error TS2304: Cannot find name 'vat'" });
  },
  "Busy doing nothing": (emit) => emit({ kind: "assistant-text", text: "Let me read the code again." }),
  "Goes silent": () => undefined,
  "Waits for its eval": (emit) => {
    emit({ kind: "tool-call", toolUseId: "e1", toolName: "Bash", inputSummary: JSON.stringify({ command: "node eval.mjs", run_in_background: true }) });
    emit({ kind: "tool-result", toolUseId: "e1", isError: false, summary: "Command running in background with ID: b1" });
  },
  "Runs out of turns": (_emit, _worktree, _finish, exit) => exit({ outcome: "exited", exitCode: 1, stderrTail: "" }, { kind: "result", subtype: "error_max_turns", isError: true, sessionId: "s", numTurns: 50, totalCostUsd: 0.5, resultText: "" }),
  "Shadow loops": (emit, worktree, finish) => {
    for (let index = 0; index < 6; index += 1) failingCall(emit, index);
    writeFileSync(join(worktree, "feature.txt"), "done\n");
    finish("Goal: met — done");
  },
};

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

function review(text: string, worktreeOf: (title: string) => string | null, title: string): void {
  const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
  const worktree = worktreeOf(title);
  const isMet = Boolean(worktree && existsSync(join(worktree, "feature.txt")) && readFileSync(join(worktree, "feature.txt"), "utf8") === "done\n");
  if (reviewPath) {
    mkdirSync(join(dirname(reviewPath), "qc"), { recursive: true });
    writeFileSync(join(dirname(reviewPath), "qc", "1-c1.txt"), `c1: ${isMet ? "ok" : "missing"}\n`);
  }
  if (reviewPath) writeFileSync(reviewPath, `# Review\n\n## Tiêu chí hoàn thành\n\n### 1. c1\n\n**Kết quả:** ${isMet ? "Đạt" : "Chưa đạt"}\n\n**Bằng chứng:**\n\n\`\`\`\nc1: ${isMet ? "ok" : "missing"}\n\`\`\`\n\n**Tệp:** \`qc/1-c1.txt\`\n\n## Cần người làm\n- None\n\nSummary: ${isMet ? "Ổn" : "Chưa xong"}.\nVerdict: ${isMet ? "clear" : "blocking"}\n`);
}

let orchestrator: RunOrchestrator;
const worktreeOfTitle = (title: string): string | null => {
  const task = orchestrator.listTasks().find((candidate) => candidate.title === title);
  const runId = task?.devRunIds.at(-1);
  return runId ? (orchestrator.listRuns().find((run) => run.id === runId)?.worktreePath ?? null) : null;
};

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let resolveFinished: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    resolveFinished = done;
  });
  let isDone = false;
  const worktree = input.cwd;
  const role = basename(worktree).split("-")[0] ?? "";
  const exit = (result: ClaudeRunExit, event: RunEvent | null) => {
    if (isDone) return;
    isDone = true;
    if (event) input.onEvent(event);
    resolveFinished(result);
  };
  const finish = (text: string) => exit({ outcome: "exited", exitCode: 0, stderrTail: "" }, { kind: "result", subtype: "success", isError: false, sessionId: `s${basename(worktree)}`, numTurns: 1, totalCostUsd: 0.01, resultText: text });
  setTimeout(() => {
    mkdirSync(worktree, { recursive: true });
    const text = instructionsOf(input);
    const title = /agent-fleet task "([^"]+)"/.exec(text)?.[1] ?? "";
    input.onEvent({ kind: "session-started", sessionId: `s${basename(worktree)}`, cwd: worktree, model: "fake" });
    if (role === "supervise") supervised.push(title);
    if (role === "supervise") return finish(`Risk: low\nCommit: feat(x): watchdog check\nIssue: not-required\nReasons: clear\nUncovered: ${title === "Asks for more than it says" ? "the invoice must show the price with VAT too" : "none"}\nSpec: ${specOf[title] ?? "none"}${proofsOf[title] ? `\n${proofsOf[title]}` : ""}`);
    if (role === "review") {
      review(text, worktreeOfTitle, title);
      return finish("done");
    }
    if (role === "diagnose") {
      diagnosed.add(title);
      const path = /Write your report to exactly (.+?\.md):/.exec(text)?.[1];
      if (path) writeFileSync(path, "# Diagnosis\n\nThe developer was guessing.\n\n## Next approach\nWrite the real value.\n\nSummary: Developer đoán mò.\nNeeded: nothing\nDiagnosis: code\n");
      return finish("done");
    }
    if (role !== "dev") return finish("done");
    if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: the criteria" });
    const round = (devRounds.get(title) ?? 0) + 1;
    devRounds.set(title, round);
    const roundsPath = /What earlier rounds of this task did is in (\S+?rounds\.md)\./.exec(text)?.[1];
    devTexts.set(title, [...(devTexts.get(title) ?? []), `${text}\n${roundsPath && existsSync(roundsPath) ? readFileSync(roundsPath, "utf8") : ""}`]);
    if (title === "Blocked database") return finish("Tried.\nGoal: blocked — environment: `psql: could not connect to server: Connection refused` on port 5439");
    const stuck = stuckFirstRound[title];
    if (round === 1 && stuck) {
      live.set(title, { emit: input.onEvent, finish });
      stuck(input.onEvent, worktree, finish, exit);
      return;
    }
    writeFileSync(join(worktree, "feature.txt"), "done\n");
    finish("Goal: met — done");
  }, 30);
  return { pid: undefined, finished, stop: async () => exit({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }, null) };
}

let clockOffset = 0;
const events = new Map<string, RunEvent[]>();
const baseDeps = (load: OrchestratorDependencies["store"]["load"], extra: Partial<OrchestratorDependencies> = {}): OrchestratorDependencies => ({
  store: { load, save: async () => undefined },
  runLog: { append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]), close: async () => undefined, read: async (runId: string) => events.get(runId) ?? [] },
  git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async (path: string) => git(path, "rev-parse", "HEAD") },
  startRun: fakeClaude,
  computeWorktreeDiff,
  deleteWorktree: deleteRunWorktree,
  gather: systemGatherGit,
  autoGather: false,
  issueReader: { listLabeledIssues: async () => [] },
  issuePollMinutes: 0,
  prepareWorktree: prepareRunWorktree,
  schedulerIntervalMs: 0,
  // The sweep is off: the guard alone must end stuck runs and try waiting tasks again.
  sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(WORK, "sweeps") },
  guardIntervalMs: 0,
  storage: {
    sizes: async () => ({ dataDir: WORK, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
    removeRunFiles: async () => undefined,
    removeTaskFiles: async () => undefined,
    clearSweepReports: async () => 0,
    clearDaemonLog: async () => undefined,
  },
  landingGit: systemLandingGit,
  contextFiles: new RunContextWriter(join(WORK, "run-contexts")),
  skills: { listSkills: async () => [] },
  tasksRoot: join(WORK, "tasks"),
  agent: { executable: "claude", allowedTools: ["Read"], maxTurns: null, maxBudgetUsd: null, model: null },
  maxConcurrentRuns: 16,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message.slice(0, 200) : error),
  now: () => new Date(Date.now() + clockOffset),
  createId: (() => {
    let counter = 0;
    return () => `w${String(++counter).padStart(3, "0")}-0000-0000-0000-000000000000`;
  })(),
  summarizePlainly: async (failure) => `Tóm tắt: ${failure.title}`,
  checkRetryDelaysMs: [100],
  readyPollMs: 100,
  ...extra,
});

orchestrator = await RunOrchestrator.create(
  baseDeps(async () => ({
    workspaces: [],
    projects,
    runs: [],
    tasks: [],
    agents,
    workflows,
    issueSources: [],
    teamFile: null,
    repositorySettings: [settings("p1"), settings("p2", { policy: "shadow" })],
  })),
);

const byTitle = (title: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.title === title);
  if (!task) throw new Error(`no task ${title}`);
  return task;
};
const devRunsOf = (title: string): Run[] => byTitle(title).devRunIds.length === 0 ? [] : orchestrator.listRuns().filter((run) => run.taskId === byTitle(title).id && run.role === "dev");
const isSettled = (task: Task) => ["done", "failed", "on-hold"].includes(task.stage) && !task.recovery;
async function until(condition: () => boolean, label: string): Promise<boolean> {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    orchestrator.pumpTasks();
    if (condition()) return true;
    await sleep(100);
  }
  log("deadline reached waiting for", label);
  return false;
}
const base = { mode: { kind: "workflow" as const, workflowId: "dev-review" }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true, dependsOn: [], risk: "low" as const, goal: null, acceptance: [] };
const create = (title: string, projectId = "p1") => orchestrator.createTask({ ...base, homeProjectId: projectId, title, description: `${title}.\n\nDone when:\n- c1\n\nManual checks when merging:\n- none` });
const settle = (titles: string[]) => until(() => titles.map(byTitle).every(isSettled), titles.join(", "));

// Phase A: stuck in ways that need no clock.
const loops = await create("Loops on one error");
const turns = await create("Runs out of turns");
const shadow = await create("Shadow loops", "p2");
await orchestrator.startTasks([loops.id, turns.id, shadow.id]);
await settle(["Loops on one error", "Runs out of turns", "Shadow loops"]);

const loopsTask = byTitle("Loops on one error");
const loopsRuns = devRunsOf("Loops on one error");
check(
  "W1 a developer failing the same command the same way 5 times is ended while running; the round counts as one without progress and the task goes on with a new session that is told why",
  loopsTask.stage === "done" && loopsRuns[0]?.watchdog?.kind === "repeating" && loopsRuns[0]?.status === "succeeded" && devRounds.get("Loops on one error") === 2 && (loopsTask.ledger[0]?.stuckRun ?? "").includes("npm test") && (devTexts.get("Loops on one error")?.[1] ?? "").includes("ended the last developer run while it was still running"),
  `stage=${loopsTask.stage} watchdog=${JSON.stringify(loopsRuns[0]?.watchdog)} rounds=${devRounds.get("Loops on one error")} ledger=${loopsTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")}`,
);
check(
  "W1c a developer stuck repeating itself is diagnosed before the next round, and that round reads what was tried, from the run's own log",
  diagnosed.has("Loops on one error") && (loopsTask.ledger[0]?.tried ?? []).some((attempt) => attempt.includes("changed feature.txt → `npm test` still failed")) && (devTexts.get("Loops on one error")?.[1] ?? "").includes("Tried and did not work"),
  `diagnosed=${diagnosed.has("Loops on one error")} tried=${JSON.stringify(loopsTask.ledger[0]?.tried)}`,
  `stage=${loopsTask.stage} watchdog=${JSON.stringify(loopsRuns[0]?.watchdog)} rounds=${devRounds.get("Loops on one error")} ledger=${loopsTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")}`,
);
check(
  "W1b the half-written file the stuck run left is kept in that round's snapshot, and the next round finishes it",
  Object.keys(loopsTask.ledger[0]?.snapshots ?? {}).length > 0 && loopsTask.stopKind === null,
  `snapshots=${JSON.stringify(loopsTask.ledger[0]?.snapshots)}`,
);
const turnsTask = byTitle("Runs out of turns");
check(
  "W9 a run that uses all its turns is ended as stuck, not failed, and the task goes on",
  turnsTask.stage === "done" && devRunsOf("Runs out of turns")[0]?.watchdog?.kind === "run-cap" && turnsTask.retryCount === 0,
  `stage=${turnsTask.stage} watchdog=${JSON.stringify(devRunsOf("Runs out of turns")[0]?.watchdog)} retries=${turnsTask.retryCount}`,
);
const shadowNotes = existsSync(join(WORK, "tasks", shadow.id, "anti-stuck-shadow.md")) ? readFileSync(join(WORK, "tasks", shadow.id, "anti-stuck-shadow.md"), "utf8") : "";
check(
  "W8 in shadow mode the watchdog only writes what it would have done; the run is not ended",
  byTitle("Shadow loops").stage === "done" && shadowNotes.includes("would end run") && !devRunsOf("Shadow loops")[0]?.watchdog,
  `stage=${byTitle("Shadow loops").stage} notes=${shadowNotes.trim().split("\n").at(-1)}`,
);

// Phase B: stuck in ways only time shows. The clock jumps 31 minutes; the busy developer is still
// talking, the silent one is not, and the one waiting for its eval is waiting for a background command.
const busy = await create("Busy doing nothing");
const silent = await create("Goes silent");
const waits = await create("Waits for its eval");
await orchestrator.startTasks([busy.id, silent.id, waits.id]);
await until(() => ["Busy doing nothing", "Goes silent", "Waits for its eval"].every((title) => live.has(title)), "three stuck developers");
await sleep(300);
await orchestrator.runGuard();
clockOffset += 31 * MINUTE;
live.get("Busy doing nothing")?.emit({ kind: "assistant-text", text: "Reading the code once more." });
await orchestrator.runGuard();
const waitsRun = devRunsOf("Waits for its eval")[0];
check(
  "W4 a developer waiting for its own background command is not ended, however long the clock says",
  waitsRun?.status === "running" && !waitsRun.watchdog,
  `status=${waitsRun?.status} watchdog=${JSON.stringify(waitsRun?.watchdog)}`,
);
const evalWorktree = waitsRun?.worktreePath;
if (evalWorktree) writeFileSync(join(evalWorktree, "feature.txt"), "done\n");
live.get("Waits for its eval")?.finish("Goal: met — done");
await settle(["Busy doing nothing", "Goes silent", "Waits for its eval"]);
const busyRun = devRunsOf("Busy doing nothing")[0];
check(
  "W2 a developer that keeps working 30 minutes without changing anything is ended, and the task finishes in a new session",
  byTitle("Busy doing nothing").stage === "done" && busyRun?.watchdog?.kind === "no-progress" && devRounds.get("Busy doing nothing") === 2,
  `stage=${byTitle("Busy doing nothing").stage} watchdog=${JSON.stringify(busyRun?.watchdog)}`,
);
const silentRun = devRunsOf("Goes silent")[0];
check(
  "W3 a silent developer is ended with the sweep turned off, and its task goes on instead of failing",
  byTitle("Goes silent").stage === "done" && silentRun?.watchdog?.kind === "silent" && byTitle("Goes silent").retryCount === 0,
  `stage=${byTitle("Goes silent").stage} watchdog=${JSON.stringify(silentRun?.watchdog)}`,
);
check("W4b the developer that waited finishes in its first round", byTitle("Waits for its eval").stage === "done" && devRounds.get("Waits for its eval") === 1, `stage=${byTitle("Waits for its eval").stage}`);

// Phase B2: changing code without getting closer. Each developer has a failing check; the check
// moves the clock and changes their worktree as their edits would.
const churner = await create("Changes without getting closer");
const flipper = await create("Flips between two versions");
const closer = await create("Gets closer slowly");
const churnTitles = ["Changes without getting closer", "Flips between two versions", "Gets closer slowly"];
await orchestrator.startTasks([churner.id, flipper.id, closer.id]);
await until(() => churnTitles.every((title) => live.has(title)), "three developers with a failing check");
await sleep(300);
await orchestrator.runGuard();
const worktreeOf = (title: string) => devRunsOf(title)[0]?.worktreePath ?? "";
const step = async (minutes: number, edits: Record<string, string>) => {
  clockOffset += minutes * MINUTE;
  for (const title of churnTitles) live.get(title)?.emit({ kind: "assistant-text", text: "Trying another way." });
  for (const [title, content] of Object.entries(edits)) if (worktreeOf(title)) writeFileSync(join(worktreeOf(title), "feature.txt"), content);
  await orchestrator.runGuard();
};
await step(1, { "Flips between two versions": "A\n" });
await step(1, { "Flips between two versions": "B\n" });
await step(1, { "Flips between two versions": "A\n" });
await step(1, { "Flips between two versions": "B\n" });
await step(12, { "Changes without getting closer": "try 1\n", "Gets closer slowly": "step 1\n" });
await step(12, { "Changes without getting closer": "try 2\n", "Gets closer slowly": "step 2\n" });
live.get("Gets closer slowly")?.emit({ kind: "tool-call", toolUseId: "t2", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) });
live.get("Gets closer slowly")?.emit({ kind: "tool-result", toolUseId: "t2", isError: true, summary: "FAIL src/price.test.ts\nTests: 2 failed, 3 passed" });
await step(12, { "Changes without getting closer": "try 3\n", "Gets closer slowly": "step 3\n" });
await step(12, { "Changes without getting closer": "try 4\n", "Gets closer slowly": "step 4\n" });
const closerRun = devRunsOf("Gets closer slowly")[0];
check(
  "W13 a developer whose check gets better (a build error became a test failure) is not ended, though it is still failing",
  closerRun?.status === "running" && !closerRun.watchdog,
  `status=${closerRun?.status} watchdog=${JSON.stringify(closerRun?.watchdog)}`,
);
if (worktreeOf("Gets closer slowly")) writeFileSync(join(worktreeOf("Gets closer slowly"), "feature.txt"), "done\n");
live.get("Gets closer slowly")?.finish("Goal: met — done");
await settle(churnTitles);
const churnRun = devRunsOf("Changes without getting closer")[0];
check(
  "W10 a developer that keeps changing code for 45 minutes after a check failed, with no check getting better, is ended though its files keep changing; a diagnosis runs and the task finishes",
  churnRun?.watchdog?.kind === "no-result" && diagnosed.has("Changes without getting closer") && byTitle("Changes without getting closer").stage === "done",
  `watchdog=${JSON.stringify(churnRun?.watchdog)} diagnosed=${diagnosed.has("Changes without getting closer")} stage=${byTitle("Changes without getting closer").stage}`,
);
const flipRun = devRunsOf("Flips between two versions")[0];
check(
  "W11 a developer whose code goes back to an earlier version twice is ended as oscillating; a diagnosis runs and the task finishes",
  flipRun?.watchdog?.kind === "oscillating" && diagnosed.has("Flips between two versions") && byTitle("Flips between two versions").stage === "done",
  `watchdog=${JSON.stringify(flipRun?.watchdog)} diagnosed=${diagnosed.has("Flips between two versions")} stage=${byTitle("Flips between two versions").stage}`,
);
check("W13b the developer that was getting closer finishes in its first round, with no diagnosis", byTitle("Gets closer slowly").stage === "done" && !diagnosed.has("Gets closer slowly") && devRounds.get("Gets closer slowly") === 1, `stage=${byTitle("Gets closer slowly").stage}`);

// Phase B3: the machine sleeps two hours while a developer works. The guard beats every minute, so
// the gap is seen as sleep and no clock counts it.
const sleeper = await RunOrchestrator.create(
  baseDeps(async () => ({ workspaces: [], projects, runs: [], tasks: [], agents, workflows, issueSources: [], teamFile: null, repositorySettings: [settings("p1")] }), { guardIntervalMs: MINUTE }),
);
live.delete("Goes silent");
devRounds.delete("Goes silent");
const sleepTask = await sleeper.createTask({ ...base, homeProjectId: "p1", title: "Goes silent", description: "Sleep.\n\nDone when:\n- c1\n\nManual checks when merging:\n- none" });
await sleeper.startTasks([sleepTask.id]);
const sleepDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < sleepDeadline && !live.has("Goes silent")) {
  sleeper.pumpTasks();
  await sleep(100);
}
await sleep(300);
await sleeper.runGuard();
clockOffset += 120 * MINUTE;
await sleeper.runGuard();
const sleptRun = sleeper.listRuns().find((run) => run.taskId === sleepTask.id && run.role === "dev");
check("B3 a developer is not ended because the machine slept two hours, and the task's hours do not count them", sleptRun?.status === "running" && !sleptRun.watchdog && (sleptRun.sleptMs ?? 0) >= 118 * MINUTE, `status=${sleptRun?.status} watchdog=${JSON.stringify(sleptRun?.watchdog)} slept=${Math.round((sleptRun?.sleptMs ?? 0) / MINUTE)}m`);
await sleeper.stopAgentsForShutdown();

// Phase C: a task waiting to be tried again is tried by the guard, with the sweep off.
const blocked = await create("Blocked database");
await orchestrator.startTasks([blocked.id]);
await settle(["Blocked database"]);
const waiting = byTitle("Blocked database");
const nextAttempt = waiting.nextAttemptAt ? Date.parse(waiting.nextAttemptAt) : 0;
await orchestrator.runGuard();
const tooEarly = byTitle("Blocked database").stage === "failed";
clockOffset += 16 * MINUTE;
await orchestrator.runGuard();
const retried = byTitle("Blocked database");
check(
  "W6 a blocked task records when it is tried next and the guard tries it then, with the sweep off",
  waiting.stopKind === "blocked" && waiting.isRetryable && nextAttempt - (Date.now() + clockOffset - 16 * MINUTE) <= 16 * MINUTE && tooEarly && retried.retryCount === 1 && retried.stage !== "failed",
  `stop=${waiting.stopKind} next=${waiting.nextAttemptAt} tooEarly=${tooEarly} after=${retried.stage} retries=${retried.retryCount}`,
);

// Phase D: a daemon crashed with an agent still running. The new daemon ends that agent before its
// task goes on, and leaves alone a process that only has a recorded number.
const orphan = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" });
const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" });
await sleep(500);
const isAlive = (pid: number | undefined) => {
  try {
    process.kill(pid ?? -1, 0);
    return true;
  } catch {
    return false;
  }
};
const crashedRun = (id: string, pid: number | undefined, spawnedAt: string): Run => ({
  id,
  projectId: "p1",
  prompt: "left running",
  worktreeName: `dev-${id}`,
  status: "running",
  createdAt: spawnedAt,
  startedAt: spawnedAt,
  finishedAt: null,
  sessionId: null,
  worktreePath: null,
  baseCommit: null,
  totalCostUsd: null,
  permissionDenialCount: 0,
  failureReason: null,
  lastActivity: null,
  mergedInto: null,
  mergeState: null,
  mergeNote: null,
  resolvesRunId: null,
  taskId: null,
  role: "dev",
  agentId: "dev",
  extraDirs: [],
  instructions: null,
  goalRounds: null,
  goalOutcome: null,
  goalFeedbackCount: 0,
  goalFeedback: null,
  pid: pid ?? null,
  spawnedAt,
});
const restarted = await RunOrchestrator.create(
  baseDeps(async () => ({
    workspaces: [],
    projects,
    runs: [crashedRun("orphan", orphan.pid, new Date().toISOString()), crashedRun("reused", bystander.pid, new Date(Date.now() - 3 * 60 * MINUTE).toISOString())],
    tasks: [],
    agents,
    workflows,
    issueSources: [],
    teamFile: null,
    repositorySettings: [settings("p1")],
  })),
);
await sleep(500);
check(
  "W7 after a crash the new daemon ends the agent the old one left running and marks its run interrupted, but not a process that only reuses a recorded number",
  !isAlive(orphan.pid) && isAlive(bystander.pid) && restarted.listRuns().every((run) => run.status === "interrupted"),
  `orphanAlive=${isAlive(orphan.pid)} bystanderAlive=${isAlive(bystander.pid)} runs=${restarted.listRuns().map((run) => run.status).join(",")}`,
);
bystander.kill();

// Phase E: the handover gate. A task that could only wait for a person once it runs waits at intake
// instead; a task that can run to its pull request alone goes through.
const gateRepos = { gated: makeRepo("gated"), localgate: makeRepo("localgate") };
git(WORK, "init", "-q", "--bare", "-b", "main", join(WORK, "gated.git"));
git(gateRepos.gated, "remote", "add", "origin", join(WORK, "gated.git"));
git(gateRepos.gated, "push", "-q", "origin", "main");
const gateProjects = [
  { id: "g1", name: "gated", repoPath: gateRepos.gated },
  { id: "g2", name: "localgate", repoPath: gateRepos.localgate },
];
const gateAgents: AgentProfile[] = [{ ...agents[0], id: "gdev", projectIds: ["g1", "g2"], commandAllowlist: ["pnpm test", "node"] } as AgentProfile, agents[1] as AgentProfile, agents[2] as AgentProfile];
const gateWorkflows: Workflow[] = [{ id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "gdev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] }];
const gate = await RunOrchestrator.create(
  baseDeps(
    async () => ({
      workspaces: [],
      projects: gateProjects,
      runs: [],
      tasks: [],
      agents: gateAgents,
      workflows: gateWorkflows,
      issueSources: [],
      teamFile: null,
      repositorySettings: [{ ...settings("g1"), landing: "pr" as const, antiStuck: { ...DEFAULT_ANTI_STUCK } }, { ...settings("g2"), antiStuck: { ...DEFAULT_ANTI_STUCK, probeAcceptance: false } }],
    }),
    { rescueTask: async () => ({ verdict: "leave", reason: "test", goal: null, decision: null }) },
  ),
);
const gateCreate = (title: string, projectId: string, description: string, acceptance: string[] = []) => gate.createTask({ ...base, homeProjectId: projectId, title, description, acceptance });
const gateTasks = [
  await gateCreate("Ready to hand over", "g1", "Ready.\n\nDone when:\n- c1 — Proof: a script prints it", ["node gate.mjs"]),
  await gateCreate("No criteria", "g1", "Just make it better."),
  await gateCreate("Lands locally", "g2", "Local.\n\nDone when:\n- c1 — Proof: a script prints it"),
  await gateCreate("Developer may not run it", "g1", "Eval.\n\nDone when:\n- c1 — Proof: a script prints it", ["python eval.py"]),
  await gateCreate("Asks for more than it says", "g1", "Show the price with VAT in the cart and on the invoice.\n\nDone when:\n- the cart shows the price with VAT — Proof: curl the cart, the response has priceWithVat"),
  await gateCreate("Contradicts its acceptance", "g1", "Prices.\n\nDone when:\n- c1 — Proof: a script prints it"),
  await gateCreate("Proof already passes", "g1", "Gate.\n\nDone when:\n- the gate prints its line — Proof: node gate.mjs prints it"),
  await gateCreate("Proof fails as it should", "g1", "Feature.\n\nDone when:\n- feature.txt exists — Proof: a check that fails until feature.txt exists"),
  await gateCreate("No way to prove", "g1", "Look.\n\nDone when:\n- the page looks right — Proof: look at the page"),
  await gateCreate("Checked by hand", "g1", "Look.\n\nDone when:\n- the page looks right (kiểm tay)"),
];
const gateById = (id: string) => gate.listTasks().find((task) => task.id === id) as Task;
const gateDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < gateDeadline && !gateTasks.every((task) => gateById(task.id).isChecked || gateById(task.id).stage === "failed")) await sleep(100);
const [readyTask, noCriteria, localTask, refusedTask, uncoveredTask, contradicts, alreadyPasses, failsAsItShould, noWay, byHand] = gateTasks.map((task) => gateById(task.id));
const isGateStop = (task: Task | undefined, words: string) => task?.stage === "failed" && task.stopKind === "not-ready" && task.needsPerson !== null && task.spent.rounds === 0 && task.devRunIds.length === 0 && (task.failureReason ?? "").includes(words) && existsSync(join(WORK, "tasks", task.id, "stop.md"));
check("G1 a task with criteria, landing by pull request, the rescuer on and acceptance commands the developer may run passes the handover gate", readyTask?.stopKind === null && readyTask.isChecked && readyTask.stage !== "failed", `stage=${readyTask?.stage} stop=${readyTask?.stopKind} reason=${(readyTask?.failureReason ?? "").slice(0, 160)}`);
check("G2 a task with no criterion and no goal waits at intake, before any agent writes code", isGateStop(noCriteria, "Done when"), `stage=${noCriteria?.stage} stop=${noCriteria?.stopKind}`);
check("G3 a task in a repository that lands locally waits at intake, because running out of budget there would wait for a person", isGateStop(localTask, "lands locally"), `stage=${localTask?.stage} stop=${localTask?.stopKind}`);
check("G4 a task whose acceptance command the developer may not run waits at intake, naming the command", isGateStop(refusedTask, "`python eval.py`"), `stage=${refusedTask?.stage} stop=${refusedTask?.stopKind} reason=${(refusedTask?.failureReason ?? "").slice(0, 160)}`);
check("G6 a request that asks for more than its criteria cover waits at intake, naming what no criterion covers", isGateStop(uncoveredTask, "the invoice must show the price with VAT too"), `stage=${uncoveredTask?.stage} stop=${uncoveredTask?.stopKind} reason=${(uncoveredTask?.failureReason ?? "").slice(0, 200)}`);
check("G7 a problem with the task itself, found at intake, stops it there as a question for its author", isGateStop(contradicts, "which one is right?"), `stage=${contradicts?.stage} stop=${contradicts?.stopKind}`);
check("G8 a planned proof that already passes on the target branch proves nothing, so the task waits at intake", isGateStop(alreadyPasses, "đã pass trên nhánh đích") && alreadyPasses?.proofPlan?.[0]?.status === "passes", `stage=${alreadyPasses?.stage} plan=${JSON.stringify(alreadyPasses?.proofPlan)}`);
check("G9 a criterion with no command to prove it waits at intake, unless its author marks it (kiểm tay)", isGateStop(noWay, "chưa có cách nào") && byHand?.stopKind === null && byHand.isChecked && byHand.proofPlan?.[0]?.status === "manual", `noWay=${noWay?.stopKind} byHand=${byHand?.stopKind}/${byHand?.proofPlan?.[0]?.status}`);
check("G10 a planned proof that fails on the target branch, as it should before the change, passes intake and is kept for the developer and QC", failsAsItShould?.stopKind === null && failsAsItShould.isChecked && failsAsItShould.proofPlan?.[0]?.status === "fails" && failsAsItShould.proofPlan[0].command === FEATURE_CHECK, `stop=${failsAsItShould?.stopKind} plan=${JSON.stringify(failsAsItShould?.proofPlan)}`);
const fixed = await gate.updateTask(noWay?.id ?? "", { title: "No way to prove", description: "Look.\n\nDone when:\n- the page looks right (kiểm tay)", goal: null, acceptance: [], mode: base.mode, priority: base.priority, risk: base.risk, dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null });
const fixDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < fixDeadline && !(gateById(fixed.id).isChecked || (gateById(fixed.id).stage === "failed" && gateById(fixed.id).stopKind !== null && gateById(fixed.id).updatedAt !== fixed.updatedAt))) await sleep(100);
const refixed = gateById(fixed.id);
check("G11 once its author edits a task stopped at intake, it goes through intake again on its own", refixed.stopKind === null && refixed.isChecked && refixed.stage !== "failed", `stage=${refixed.stage} stop=${refixed.stopKind} checked=${refixed.isChecked}`);
await gate.startTasks([failsAsItShould?.id ?? ""]);
const planDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < planDeadline && !(devTexts.get("Proof fails as it should") ?? []).length) {
  gate.pumpTasks();
  await sleep(100);
}
check("G12 the developer is told the command planned at intake to prove each criterion", (devTexts.get("Proof fails as it should")?.[0] ?? "").includes(FEATURE_CHECK), `devRuns=${(devTexts.get("Proof fails as it should") ?? []).length}`);
await gate.startTasks([noCriteria?.id ?? ""]);
const regateDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < regateDeadline && !(gateById(noCriteria?.id ?? "").stage === "failed" && gateById(noCriteria?.id ?? "").stopKind === "not-ready")) await sleep(100);
const regated = gateById(noCriteria?.id ?? "");
check("G5 Start on a task stopped at intake sends it through intake again instead of straight to a developer", regated.stopKind === "not-ready" && regated.devRunIds.length === 0 && !regated.isChecked, `stage=${regated.stage} stop=${regated.stopKind} checked=${regated.isChecked} devRuns=${regated.devRunIds.length}`);

// Phase F: the intake run in the chat where the task is written, before it exists (check_task).
const supervisedBefore = supervised.length;
const roughDraft = { homeProjectId: "g1", title: "Cart shows VAT", description: "Show the price with VAT.\n\nDone when:\n- the cart shows the price with VAT", goal: null, acceptance: [], mode: base.mode, priority: base.priority, risk: base.risk, dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null };
const rough = await gate.checkTask({ ...roughDraft, proofs: [null] });
const goodDraft = { ...roughDraft, description: "Show the price with VAT.\n\nDone when:\n- feature.txt exists — Proof: a check that fails until feature.txt exists" };
const good = await gate.checkTask({ ...goodDraft, proofs: [FEATURE_CHECK] });
check(
  "G13 check_task runs the intake on a draft before it exists: a line with no proof and no command is a gap; once fixed, the proof runs on the target branch and fails as it should, and nothing was created",
  !rough.ready && rough.gaps.some((gap) => gap.includes("— Proof")) && rough.gaps.some((gap) => gap.includes("chưa có cách nào")) && good.ready && good.proofPlan[0]?.status === "fails" && !gate.listTasks().some((task) => task.title === "Cart shows VAT"),
  `rough=${JSON.stringify(rough.gaps).slice(0, 200)} good=${good.ready}/${good.proofPlan[0]?.status}`,
);
const forbidden = join(WORK, "forbidden.txt");
const refusedDraft = await gate.checkTask({ ...goodDraft, proofs: [`python3 -c "open('${forbidden}','w').write('x')"`] });
const sneaky = await gate.checkTask({ ...goodDraft, proofs: [`node gate.mjs $(touch ${forbidden})`] });
check("B4 a proof command the developer may not run is refused without being run, also when it hides in $(…)", !refusedDraft.ready && !sneaky.ready && !existsSync(forbidden) && refusedDraft.proofPlan[0]?.status === "cannot-run", `ran=${existsSync(forbidden)} status=${refusedDraft.proofPlan[0]?.status}/${sneaky.proofPlan[0]?.status}`);
const unwritten = await gate.checkTask({ ...goodDraft, proofs: ["node tests/vat.test.mjs"] });
const wrong = await gate.checkTask({ ...goodDraft, proofs: ['node -e "process.exit(1"'] });
const needsServer = await gate.checkTask({ ...goodDraft, proofs: ["node -e \"fetch('http://127.0.0.1:59999/').catch((e) => { console.log(String(e.cause)); process.exit(1); })\""] });
check(
  "B4b a proof whose test is not written yet passes intake and says which file is missing; a broken command and one that needs a server nobody starts do not",
  unwritten.ready && unwritten.proofPlan[0]?.status === "unwritten" && (unwritten.proofPlan[0]?.detail ?? "").includes("tests/vat.test.mjs") && !wrong.ready && wrong.proofPlan[0]?.status === "broken" && !needsServer.ready && needsServer.proofPlan[0]?.status === "cannot-run",
  `unwritten=${JSON.stringify(unwritten.proofPlan[0])} wrong=${wrong.proofPlan[0]?.status} server=${needsServer.proofPlan[0]?.status} ${needsServer.proofPlan[0]?.detail}`,
);
const noWorktree = await RunOrchestrator.create(
  baseDeps(async () => ({ workspaces: [], projects: gateProjects, runs: [], tasks: [], agents: gateAgents, workflows: gateWorkflows, issueSources: [], teamFile: null, repositorySettings: [{ ...settings("g1"), landing: "pr" as const, antiStuck: { ...DEFAULT_ANTI_STUCK } }] }), {
    rescueTask: async () => ({ verdict: "leave", reason: "test", goal: null, decision: null }),
    prepareWorktree: async () => {
      throw new Error("pnpm install failed");
    },
  }),
);
const untried = await noWorktree.checkTask({ ...goodDraft, proofs: [FEATURE_CHECK] });
check("B4c when the proofs could not be tried at all, the task is not ready", !untried.ready && untried.gaps.some((gap) => gap.includes("could not try")), `ready=${untried.ready} gaps=${JSON.stringify(untried.gaps).slice(0, 200)}`);
const handed = await gate.createTask({ ...goodDraft, title: "Cart shows VAT", hold: true, checked: { commitTitle: "feat(cart): show prices with vat", proofs: [FEATURE_CHECK], checkedAt: good.checkedAt } });
const handedDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < handedDeadline && !(gateById(handed.id).isChecked || gateById(handed.id).stage === "failed")) await sleep(100);
const handedTask = gateById(handed.id);
check(
  "G14 a task created with what check_task settled skips the supervisor: Agent Fleet only runs its own checks again and queues it",
  handedTask.isChecked && handedTask.stopKind === null && handedTask.commitTitle === "feat(cart): show prices with vat" && handedTask.proofPlan?.[0]?.status === "fails" && supervised.length === supervisedBefore,
  `checked=${handedTask.isChecked} stop=${handedTask.stopKind} supervised=${supervised.length - supervisedBefore} note=${handedTask.readinessNote}`,
);

const failed = results.filter((passed) => !passed).length;
log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
