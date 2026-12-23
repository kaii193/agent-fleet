import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { AgentProfile, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-epic-check");
const BARE = join(WORK, "origin.git");
const REPO = join(WORK, "calc");
const INTEGRATION_BRANCH = "feat/calc-ops";
const DEADLINE_MS = 120_000;
process.env.AGENT_FLEET_GH = join(ROOT, "scripts", "e2e", "fake-gh.mjs");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const log = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const results: Array<{ name: string; passed: boolean; detail: string }> = [];
const check = (name: string, passed: boolean, detail = "") => {
  results.push({ name, passed, detail });
  log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
git(WORK, "init", "-q", "--bare", "-b", "main", BARE);
const seed = join(WORK, "seed");
mkdirSync(seed);
git(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n.env\n");
writeFileSync(join(seed, "README.md"), "calc\n");
git(seed, "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
git(seed, "remote", "add", "origin", BARE);
git(seed, "push", "-q", "origin", "main", "main:dev");
git(WORK, "clone", "-q", BARE, REPO);
writeFileSync(join(REPO, ".env"), "DATABASE_URL=postgresql://fake-for-the-check\n");

const agents: AgentProfile[] = [
  { id: "supervisor", name: "Supervisor", role: "supervise", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "planner", name: "Planner", role: "plan", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "deep", name: "Deep reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [
  { id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] },
  { id: "standard", name: "Standard", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
  { id: "high-risk", name: "High risk", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "deep", waitForApproval: false }] },
];

const events = new Map<string, RunEvent[]>();
const runsSeen: Array<{ role: string; title: string; files: string[]; hasEnv: boolean; knowsBranch: boolean }> = [];
let idCounter = 0;

function fileNameFor(prompt: string): string | null {
  const match = /agent-fleet task "([^"]+)"/.exec(prompt);
  return match?.[1] ? `${match[1].toLowerCase().replace(/[^a-z0-9]+/g, "-")}.txt` : null;
}

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  const worktreeName = basename(input.cwd);
  const worktree = input.cwd;
  setTimeout(() => {
    mkdirSync(worktree, { recursive: true });
    const role = worktreeName.split("-")[0] ?? "";
    const files = existsSync(worktree) ? readdirSync(worktree).filter((name) => name.endsWith(".txt")).sort() : [];
    const title = /agent-fleet task "([^"]+)"/.exec(input.prompt)?.[1] ?? "";
    runsSeen.push({ role, title, files, hasEnv: existsSync(join(worktree, ".env")), knowsBranch: input.prompt.includes("This worktree is the feature's integration branch `feat/calc-ops`") });
    if (role === "plan") {
      const planPath = /Write the plan to exactly (.+?plan\.md)/.exec(input.prompt)?.[1];
      const orderPath = /Then write (.+?order\.json) as JSON/.exec(input.prompt)?.[1];
      if (planPath) writeFileSync(planPath, `# Plan\n\nClarified by the planner: ${input.prompt.includes("decide everything still open") ? "yes" : "no"}\n`);
      if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [["calc"]] }));
    }
    if (role === "dev") {
      const fileName = fileNameFor(input.prompt);
      if (fileName) writeFileSync(join(worktree, fileName), `${title}\n`);
    }
    const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(input.prompt)?.[1];
    if (role === "review" && reviewPath) writeFileSync(reviewPath, "# Review\n\nVerdict: clear\n");
    const isFeature = ["Calc operations", "Held feature", "Paused feature", "Shared feature"].includes(title);
    const isVague = title === "Vague fix";
    const resultText = role === "supervise" ? (isFeature || isVague ? "Readiness: needs-input\nReasons: which function to change is not said" : "Readiness: ready\nRisk: low\nReasons: clear\nCommit: feat(calc): add it") : "done";
    input.onEvent({ kind: "session-started", sessionId: `s${worktreeName}`, cwd: worktree, model: "fake" });
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s${worktreeName}`, numTurns: 1, totalCostUsd: 0, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  }, 50);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

const orchestrator = await RunOrchestrator.create({
  store: {
    load: async () => ({
      workspaces: [], projects: [{ id: "p1", name: "calc", repoPath: REPO }], runs: [], tasks: [], agents, workflows, issueSources: [], teamFile: null,
      repositorySettings: [{ projectId: "p1", linkPaths: [], reviewRounds: 1, landing: "pr", targetBranch: "dev", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false } }],
    }),
    save: async () => undefined,
  },
  runLog: {
    append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
    close: async () => undefined,
    read: async (runId: string) => events.get(runId) ?? [],
  },
  git: { resolveRepoRoot: async () => REPO, readHeadCommit: async () => git(REPO, "rev-parse", "HEAD") },
  startRun: fakeClaude,
  computeWorktreeDiff,
  deleteWorktree: deleteRunWorktree,
  gather: systemGatherGit,
  autoGather: false,
  issueReader: { listLabeledIssues: async () => [] },
  issuePollMinutes: 0,
  prepareWorktree: prepareRunWorktree,
  schedulerIntervalMs: 0,
  sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(WORK, "sweeps") },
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
  maxConcurrentRuns: 3,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(),
  createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
});

const draft = { homeProjectId: "p1", goal: null, mode: { kind: "auto" as const }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true };
const parent = await orchestrator.createTask({ ...draft, title: "Calc operations", description: "Integrate the calc operations and check them together.", risk: "high", dependsOn: [], integrationBranch: INTEGRATION_BRANCH });
const multiply = await orchestrator.createTask({ ...draft, title: "Add multiply", description: "x", risk: "low", dependsOn: [], parentId: parent.id });
const square = await orchestrator.createTask({ ...draft, title: "Add square", description: "x", risk: "low", dependsOn: [multiply.id], parentId: parent.id });
const negate = await orchestrator.createTask({ ...draft, title: "Add negate", description: "x", risk: "high", dependsOn: [], parentId: parent.id });

const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
check("a feature needs no readiness check of its own", byId(parent.id).isChecked && byId(parent.id).checkRunId === null, `isChecked=${byId(parent.id).isChecked}`);
check("parent depends on all three sub-tasks", [multiply.id, square.id, negate.id].every((id) => byId(parent.id).dependsOn.includes(id)), JSON.stringify(byId(parent.id).dependsOn));

try {
  await orchestrator.createTask({ ...draft, title: "Bad", description: "x", risk: "low", dependsOn: [], parentId: multiply.id });
  check("a task without an integration branch refuses sub-tasks", false, "accepted");
} catch (error) {
  check("a task without an integration branch refuses sub-tasks", true, error instanceof Error ? error.message : String(error));
}

const heldFeature = await orchestrator.createTask({ ...draft, title: "Held feature", description: "x", risk: "high", dependsOn: [], integrationBranch: "feat/held-feature" });
const heldPart = await orchestrator.createTask({ ...draft, title: "Part of a held feature", description: "x", risk: "low", dependsOn: [], parentId: heldFeature.id });
const pausedFeature = await orchestrator.createTask({ ...draft, title: "Paused feature", description: "x", risk: "high", dependsOn: [], integrationBranch: "feat/paused-feature" });
const pausedPart = await orchestrator.createTask({ ...draft, title: "Part waiting on multiply", description: "x", risk: "low", dependsOn: [multiply.id], parentId: pausedFeature.id });
const sharedFeature = await orchestrator.createTask({ ...draft, title: "Shared feature", description: "x", risk: "high", dependsOn: [], integrationBranch: "feat/shared-feature" });
const pausedAlone = await orchestrator.createTask({ ...draft, title: "Part paused on its own", description: "x", risk: "low", dependsOn: [multiply.id], parentId: sharedFeature.id });
const keepsGoing = await orchestrator.createTask({ ...draft, title: "Part that keeps going", description: "x", risk: "low", dependsOn: [multiply.id], parentId: sharedFeature.id });
const standalone = await orchestrator.createTask({ ...draft, title: "Standalone fix", description: "x", risk: "low", dependsOn: [] });
const vague = await orchestrator.createTask({ ...draft, title: "Vague fix", description: "make it better", risk: "low", dependsOn: [] });
await orchestrator.startTasks([parent.id, multiply.id, square.id, negate.id, standalone.id, vague.id]);
await orchestrator.startTasks([heldPart.id]);
await orchestrator.startTasks([pausedFeature.id, pausedPart.id]);
await orchestrator.holdTasks([pausedFeature.id]);
await orchestrator.startTasks([sharedFeature.id, pausedAlone.id, keepsGoing.id]);
for (let attempt = 0; attempt < 100 && [pausedPart.id, pausedAlone.id, keepsGoing.id].some((id) => byId(id).stage === "checking"); attempt++) await sleep(100);
await orchestrator.holdTasks([pausedAlone.id]);
check("holding one part leaves its feature and the other parts queued", byId(pausedAlone.id).stage === "on-hold" && byId(sharedFeature.id).stage === "backlog" && !byId(sharedFeature.id).isHeld && byId(keepsGoing.id).stage === "backlog", `part=${byId(pausedAlone.id).stage} feature=${byId(sharedFeature.id).stage} other=${byId(keepsGoing.id).stage}`);
check("holding a feature also holds its parts, even one still being checked", byId(pausedPart.id).stage === "on-hold" && byId(pausedPart.id).isHeld, `${byId(pausedPart.id).stage} held=${byId(pausedPart.id).isHeld}`);
orchestrator.pumpTasks();

const names: Record<string, string> = { [parent.id]: "parent", [multiply.id]: "multiply", [square.id]: "square", [negate.id]: "negate", [standalone.id]: "standalone", [vague.id]: "vague" };
const lastSeen: Record<string, string> = {};
const deadline = Date.now() + DEADLINE_MS;
while (Date.now() < deadline) {
  orchestrator.pumpTasks();
  for (const id of Object.keys(names)) {
    const task = byId(id);
    const marker = `${task.stage} ${task.landings.map((landing) => `${landing.branch}:${landing.state}`).join(",")} ${task.failureReason ?? ""}`;
    if (lastSeen[id] !== marker) log(`${names[id]} -> ${marker}`);
    lastSeen[id] = marker;
  }
  const isParentSettled = ["done", "failed", "on-hold"].includes(byId(parent.id).stage) && byId(parent.id).landings.length > 0;
  const isStandaloneSettled = byId(standalone.id).landings.length > 0 && (byId(vague.id).landings.length > 0 || ["failed", "on-hold"].includes(byId(vague.id).stage));
  if ((isParentSettled && isStandaloneSettled) || byId(parent.id).stage === "failed") break;
  await sleep(300);
}

const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8")) as Array<{ number: number; base: string; head: string; title: string; body: string }>;
const remoteBranches = git(REPO, "ls-remote", "--heads", "origin").split("\n").map((line) => line.replace(/^.*refs\/heads\//, ""));
const integrationLog = git(REPO, "log", "--oneline", "--first-parent", `origin/${INTEGRATION_BRANCH}`);
const integrationFiles = git(REPO, "ls-tree", "--name-only", `origin/${INTEGRATION_BRANCH}`).split("\n");
log(`remote branches: ${remoteBranches.join(", ")}`);
log(`integration branch first-parent log:\n${integrationLog}`);
log(`pull requests: ${JSON.stringify(ledger.map((pr) => `${pr.head} -> ${pr.base}`))}`);

const children = [multiply, square, negate].map((child) => byId(child.id));
check("no sub-task opened a pull request", ledger.every((pr) => !pr.head.startsWith(`${INTEGRATION_BRANCH}--`)), JSON.stringify(ledger.map((pr) => pr.head)));
check("every sub-task is done with its landing merged into the integration branch", children.every((child) => child.stage === "done" && child.landings.every((landing) => landing.state === "merged" && landing.prUrl === null)));
check("each sub-task branch is pushed with a name under the feature", children.every((child) => child.landings.every((landing) => landing.branch.startsWith(`${INTEGRATION_BRANCH}--`) && remoteBranches.includes(landing.branch))), JSON.stringify(children.map((child) => child.landings.map((landing) => landing.branch))));
check("each sub-task appears as its own merge commit on the integration branch", (integrationLog.match(/Merge feat\/calc-ops--/g) ?? []).length === 3, `${(integrationLog.match(/Merge /g) ?? []).length} merges`);
check("integration branch holds all three sub-tasks' files", ["add-multiply.txt", "add-square.txt", "add-negate.txt"].every((name) => integrationFiles.includes(name)), integrationFiles.join(","));
const squareRun = runsSeen.find((run) => run.role === "dev" && run.title === "Add square");
check("a dependent sub-task starts from the integration branch with the earlier sub-task's work", Boolean(squareRun?.files.includes("add-multiply.txt")), JSON.stringify(squareRun?.files));
check("every part is planned first, and the parent's final run on the whole branch is not", ["Add multiply", "Add square", "Add negate"].every((title) => runsSeen.some((run) => run.role === "plan" && run.title === title)) && !runsSeen.some((run) => run.role === "plan" && run.title === "Calc operations"), JSON.stringify(byId(parent.id).steps.map((step) => step.role)));
check("a high-risk part is planned, then runs develop and the regular reviewer", JSON.stringify(byId(negate.id).steps.map((step) => `${step.role}:${step.agentId}`)) === JSON.stringify(["plan:planner", "dev:dev", "review:reviewer"]), JSON.stringify(byId(negate.id).steps));
check("the parent keeps the deep reviewer", byId(parent.id).steps.some((step) => step.role === "review" && step.agentId === "deep"), JSON.stringify(byId(parent.id).steps));
const parentDev = runsSeen.find((run) => run.role === "dev" && run.title === "Calc operations");
check("the parent's dev run sees every sub-task's work", ["add-multiply.txt", "add-negate.txt", "add-square.txt"].every((name) => parentDev?.files.includes(name)), JSON.stringify(parentDev?.files));
check("the parent's developer is told its worktree is the integration branch", Boolean(parentDev?.knowsBranch));
check("the parent was deep-reviewed before landing", runsSeen.some((run) => run.role === "review" && run.title === "Calc operations"));
const parentPrs = ledger.filter((pr) => pr.head === INTEGRATION_BRANCH);
check("exactly one pull request for the feature, from the integration branch into dev", parentPrs.length === 1 && parentPrs[0]?.base === "dev", JSON.stringify(parentPrs.map((pr) => `${pr.head} -> ${pr.base}`)));
check("the feature pull request lists its sub-tasks", ["Add multiply", "Add square", "Add negate"].every((title) => parentPrs[0]?.body.includes(title)));
check("the parent waits for a person to merge", byId(parent.id).stage === "done" && byId(parent.id).landings[0]?.state === "open");
const standalonePrs = ledger.filter((pr) => pr.head.includes("standalone-fix"));
const vagueTask = byId(vague.id);
const vaguePlan = vagueTask.planPath ? readFileSync(vagueTask.planPath, "utf8") : "";
check("a vague task still runs: the planner clarifies it, then it is implemented and landed", vagueTask.stage === "done" && vagueTask.landings[0]?.state === "open" && vaguePlan.includes("Clarified by the planner: yes"), `${vagueTask.stage} plan=${JSON.stringify(vaguePlan.slice(0, 40))} steps=${vagueTask.steps.map((step) => step.role).join(">")}`);
check("a task without a parent still opens its own pull request into dev", standalonePrs.length === 1 && standalonePrs[0]?.base === "dev", JSON.stringify(standalonePrs.map((pr) => `${pr.head} -> ${pr.base}`)));

check("a part whose feature is On hold never starts", byId(heldPart.id).stage === "backlog" && !runsSeen.some((run) => run.title === "Part of a held feature" && run.role === "dev"), byId(heldPart.id).stage);
check("every agent worktree has the repository's .env", runsSeen.length > 0 && runsSeen.every((run) => run.hasEnv), `${runsSeen.filter((run) => run.hasEnv).length}/${runsSeen.length}`);
check(".env is never committed to a pushed branch", !git(REPO, "log", "--all", "--name-only", "--format=").split("\n").includes(".env"));

await orchestrator.shutdown?.();
const failed = results.filter((result) => !result.passed);
log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length > 0 ? 1 : 0);
