import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { AgentProfile, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { decide, manualChecksDoneOf, openManualChecksOf } from "../../packages/daemon/src/pr-reviewer.ts";
import { personTodosOf, planCriteriaOf, planDecisionsOf } from "../../packages/daemon/src/task-coordinator.ts";
import { criteriaOf, localImagesOf, proofGapOf } from "../../packages/shared/src/acceptance-proof.ts";
import { lastMatchingIn } from "../../packages/daemon/src/json-block.ts";
import { readTaskWritingGuide } from "../../packages/mcp/src/writing-guide.ts";
import { resolveTeamFile } from "../../packages/daemon/src/team-file.ts";
import { fullGoal, GOAL_CONDITION_LIMIT } from "../../packages/daemon/src/goal-text.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-acceptance-check");
const BARE = join(WORK, "origin.git");
const REPO = join(WORK, "calc");
const DEADLINE_MS = 180_000;
const ACCEPTANCE = "node accept.mjs";
const SLOW_ACCEPTANCE = "node slow-accept.mjs";
const GATE = "node gate.mjs";
const LEGACY_GATE = "node legacy-gate.mjs";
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
git(WORK, "init", "-q", "--bare", "-b", "main", BARE);
const seed = join(WORK, "seed");
mkdirSync(seed);
git(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n");
writeFileSync(join(seed, "accept.mjs"), `import { existsSync, readFileSync } from "node:fs";\nconst value = existsSync("feature.txt") ? readFileSync("feature.txt", "utf8").trim() : "missing";\nconsole.log("feature: " + value + " — Tiếng Việt in ra được");\nprocess.exit(value === "real" ? 0 : 1);\n`);
writeFileSync(join(seed, "slow-accept.mjs"), `await new Promise((done) => setTimeout(done, 6000));\nconsole.log("slow check passed");\n`);
writeFileSync(join(seed, "gate.mjs"), `import { existsSync } from "node:fs";\nif (existsSync("lint-error.txt")) { console.log("1 lint error"); process.exit(1); }\nconsole.log("All checks passed");\n`);
mkdirSync(join(seed, ".claude", "skills", "gf-fleet-task"), { recursive: true });
writeFileSync(join(seed, ".claude", "skills", "gf-fleet-task", "SKILL.md"), "---\nname: gf-fleet-task\n---\n# Calc rules\nPROJECT-RULE-42: prove every change with node accept.mjs.\n");
writeFileSync(join(seed, "legacy-gate.mjs"), `console.log("1 failed, 561 passed (an old test already broken on the base branch)");\nprocess.exit(1);\n`);
git(seed, "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
git(seed, "remote", "add", "origin", BARE);
git(seed, "push", "-q", "origin", "main", "main:dev");
git(WORK, "clone", "-q", BARE, REPO);

const agents: AgentProfile[] = [
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: ["p1"], commandAllowlist: ["*"] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "planner", name: "Planner", role: "plan", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "supervisor", name: "Supervisor", role: "supervise", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [
  { id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
  { id: "plan-dev-review", name: "Plan, develop and review", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
];
const planPrompts: string[] = [];
const supervisorPrompts: string[] = [];

const events = new Map<string, RunEvent[]>();
const devPrompts: Array<{ title: string; text: string }> = [];
const diagnosisPrompts: string[] = [];
const reviewPrompts: Array<{ title: string; text: string }> = [];
const devRounds = new Map<string, number>();
const proofFolderReady: boolean[] = [];
const devStartedAt = new Map<string, number>();
const sameGapRuns: string[] = [];
const reviewRounds = new Map<string, number>();
let idCounter = 0;
const input_events: RunEvent[] = [];

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const CRITERIA_PLAN = "# Plan\n\n## Real path\nThe home page reads feature.txt.\n\n## Tiêu chí\n- Khách chưa đăng nhập mở trang chủ thấy chữ real — Bằng chứng: Ảnh chụp trang chủ khi chưa đăng nhập\n- Gọi GET /feature trả về real — Bằng chứng: curl GET /feature\n\n## Decisions\n- None\n\n## Cần người làm\n- None\n";

function act(role: string, title: string, text: string, worktree: string): string {
  if (role === "supervise") {
    supervisorPrompts.push(text);
    return `Risk: low\nCommit: feat(calc): make the feature real\nIssue: ${title === "Needs an issue" ? "required" : "not-required"}\nReasons: clear`;
  }
  if (role === "plan") {
    planPrompts.push(text);
    const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1] ?? "";
    const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1] ?? "";
    const plans: Record<string, string> = {
      "Plan finds a dead end": "# Plan\n\n## Real path\nThe guest is stopped by the login wall before the answer.\n\n## Decisions\n- Give the answering agent the new data as well — the change never reached the answer a guest gets\n\n## Cần người làm\n- None\n",
      "Plan writes criteria": CRITERIA_PLAN,
      "Plan needs a person": "# Plan\n\n## Real path\nThe embedding API is called with a key the repository does not have.\n\n## Decisions\n- None\n\n## Cần người làm\n- Add the embedding key to the repository's .env\n",
    };
    if (planPath) writeFileSync(planPath, plans[title] ?? "# Plan\n\n## Decisions\n- None\n");
    if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [["calc"]] }));
    return "done";
  }
  if (role === "diagnose") {
    diagnosisPrompts.push(text);
    const diagnosisPath = /Write your report to exactly (.+?\.md):/.exec(text)?.[1] ?? "";
    if (diagnosisPath) writeFileSync(diagnosisPath, "# Diagnosis\n\n## Next approach\nNone.\n\nSummary: Không tiến triển.\nNeeded: a person\nDiagnosis: spec\n");
    return "done";
  }
  if (role === "review") {
    reviewPrompts.push({ title, text });
    const round = (reviewRounds.get(title) ?? 0) + 1;
    reviewRounds.set(title, round);
    const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
    const qcDirectory = /Save your own evidence in (.+?): screenshots/.exec(text)?.[1] ?? "";
    if (title === "Acceptance fails until real" && qcDirectory) {
      mkdirSync(qcDirectory, { recursive: true });
      writeFileSync(join(qcDirectory, "1-home.png"), PNG);
    }
    const proofs: Record<string, string> = {
      "Acceptance fails until real": "## Tiêu chí hoàn thành\n\n### 1. feature.txt says real\n\n**Kết quả:** Đạt\n\n**Đã thử:** mở trang chủ sau khi sửa.\n\n**Bằng chứng:**\n\n![Trang chủ hiện chữ real](qc/1-home.png)\n\n```\nfeature: real — Tiếng Việt in ra được\n```\n\n<sub>Lệnh: `node accept.mjs`</sub>\n\n# Review: REVIEW-TITLE-MUST-NOT-LEAK\n\nReviewer notes that belong to the review only.\n\n## Cách người dùng kiểm thử\n\n### 1. Trang chủ hiện chữ real\n\n- Ở đâu: web (dev), trang chủ, chưa đăng nhập\n- Vai: khách vãng lai\n- Bước: 1. Mở trang chủ\n- Đúng: thấy chữ real\n- Sai: thấy chữ fake\n- [ ] Đã kiểm\n\n",
      "Review proves only part": round === 1
        ? "## Tiêu chí hoàn thành\n\n### 1. asking hi answers hello\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi hi.\n\n**Bằng chứng:**\n> Hỏi: hi\n> Trả lời: hello\n\n### 2. asking bye answers goodbye\n\n**Kết quả:** Chưa đạt\n\n**Đã thử:** chưa có lệnh nào in câu trả lời.\n\n"
        : "## Tiêu chí hoàn thành\n\n### 1. asking hi answers hello\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi hi.\n\n**Bằng chứng:**\n> Hỏi: hi\n> Trả lời: hello\n\n### 2. asking bye answers goodbye\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi bye.\n\n**Bằng chứng:**\n> Hỏi: bye\n> Trả lời: goodbye\n\n",
      "Needs an issue": "## Tiêu chí hoàn thành\n\n### 1. feature.txt says real\n\n**Kết quả:** Đạt\n\n",
      "Plan writes criteria": "## Tiêu chí hoàn thành\n\n### 1. Khách chưa đăng nhập mở trang chủ thấy chữ real\n\n**Kết quả:** Đạt\n\n### 2. Gọi GET /feature trả về real\n\n**Kết quả:** Cần người làm\n\n",
    };
    const proof = proofs[title] ?? "";
    const body = `# Review\n\n${proof}## Cần người làm\n- Try it once against the running server\n\nSummary: Ổn.\nVerdict: clear\n`;
    if (reviewPath) writeFileSync(reviewPath, body);
    return "done";
  }
  if (role !== "dev") return "done";
  devPrompts.push({ title, text });
  devStartedAt.set(title, devStartedAt.get(title) ?? Date.now());
  const proofFolder = /real evidence saved in (.+?), the way/.exec(text)?.[1];
  if (proofFolder) proofFolderReady.push(existsSync(proofFolder));
  const round = (devRounds.get(title) ?? 0) + 1;
  devRounds.set(title, round);
  if (title === "Acceptance fails until real") writeFileSync(join(worktree, "feature.txt"), round === 1 ? "fake\n" : "real\n");
  if (title === "Gate fails once") {
    writeFileSync(join(worktree, "feature.txt"), "real\n");
    if (round === 1) writeFileSync(join(worktree, "lint-error.txt"), "x\n");
    else rmSync(join(worktree, "lint-error.txt"), { force: true });
  }
  if (title === "Never makes progress") writeFileSync(join(worktree, "feature.txt"), `fake ${round}\n`);
  if (["Plan finds a dead end", "Plan writes criteria", "Plan needs a person", "Needs an issue", "Review proves only part"].includes(title)) writeFileSync(join(worktree, "feature.txt"), "real\n");
  input_events.push({ kind: "assistant-text", text: `Ran the acceptance command for ${title}, round ${round}` });
  return "Goal: met — everything passes";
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
    const text = instructionsOf(input);
    const role = worktreeName.split("-")[0] ?? "";
    const title = /agent-fleet task "([^"]+)"/.exec(text)?.[1] ?? "";
    if (role === "dev" && title === "Same goal gap") {
      sameGapRuns.push(worktreeName);
      input.onEvent({ kind: "session-started", sessionId: `s${worktreeName}`, cwd: worktree, model: "fake" });
      input.onEvent({ kind: "assistant-text", text: "Goal set: the check passes" });
      input.onEvent({ kind: "goal-feedback", text: "[the check passes]: AC2 is not shown: every eval run printed 'signed-in: skipped (EVAL_GOFIND_TOKEN not set)', so the signed-in check never ran." });
      input.onEvent({ kind: "goal-feedback", text: "[the check passes]: AC2 is not shown. Every eval run in the transcript printed 'signed-in: skipped (EVAL_GOFIND_TOKEN not set)', so the signed-in check never ran and the goal is not met." });
      return;
    }
    const resultText = act(role, title, text, worktree);
    input.onEvent({ kind: "session-started", sessionId: `s${worktreeName}`, cwd: worktree, model: "fake" });
    if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: the plan's acceptance criteria" });
    for (const event of input_events.splice(0)) input.onEvent(event);
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s${worktreeName}`, numTurns: 1, totalCostUsd: 0, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  }, 50);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

const orchestrator = await RunOrchestrator.create({
  store: {
    load: async () => ({
      workspaces: [], projects: [{ id: "p1", name: "calc", repoPath: REPO }], runs: [], tasks: [], agents, workflows, issueSources: [], teamFile: null,
      repositorySettings: [{ projectId: "p1", linkPaths: [], setupCommands: [], gates: [GATE, LEGACY_GATE], reviewRounds: 20, landing: "pr", targetBranch: "dev", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false, codeReview: false }, testAccounts: [{ who: "Consumer (khách thuê)", loginEnv: "EVAL_CONSUMER_PHONE", passwordEnv: "EVAL_PASSWORD" }] }],
    }),
    save: async () => undefined,
  },
  runLog: {
    append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
    close: async () => undefined,
    read: async (runId: string) => events.get(runId) ?? [],
  },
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
  maxConcurrentRuns: 8,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(),
  createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
  summarizePlainly: async (failure) => `Tóm tắt: ${failure.title}`,
});

let refusedGit = "";
let refusedExit = "";
const draft = { homeProjectId: "p1", mode: { kind: "workflow" as const, workflowId: "dev-review" }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true, dependsOn: [], risk: "low" as const, goal: null };
try {
  await orchestrator.createTask({ ...draft, title: "Bad goal", description: "x", goal: { condition: "Unit tests pass and `git diff` shows only app/", rounds: 2 } });
} catch (error) {
  refusedGit = error instanceof Error ? error.message : String(error);
}
try {
  await orchestrator.createTask({ ...draft, title: "Bad goal", description: "x", goal: { condition: "pnpm test exits 0", rounds: 2 } });
} catch (error) {
  refusedExit = error instanceof Error ? error.message : String(error);
}
check("a goal asking for git or an exit code is refused when the task is created", refusedGit.includes("git command") && refusedExit.includes("exit code"), `${refusedGit.slice(0, 70)} | ${refusedExit.slice(0, 70)}`);

const refusalOf = async (goal: string, acceptance: string[]) => {
  try {
    await orchestrator.createTask({ ...draft, title: "Lint", description: "x", goal: { condition: goal, rounds: 2 }, acceptance });
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
const contradiction = await refusalOf("Run `.venv/Scripts/python scripts/routing_eval.py --understand --runs 1` three times. Never run --runs 3.", ["AGENTS_DIR=data/agents .venv/Scripts/python scripts/routing_eval.py --understand --runs 3"]);
const unmeasured = await refusalOf("Before and after ingesting, run `.venv/Scripts/python eval/multi_agent_eval.py --only J1` and quote the summary line; at least 12 of 14 answer.", []);
const measured = await refusalOf("Run `.venv/Scripts/python eval/multi_agent_eval.py --only J1` and quote the summary line.", [".venv/Scripts/python eval/multi_agent_eval.py --only J1 --grade"]);
check(
  "a goal that forbids an acceptance command, or measures with a script no acceptance command runs, is refused; one whose script is an acceptance command is not",
  contradiction.includes("says not to run") && unmeasured.includes("eval/multi_agent_eval.py") && unmeasured.includes("no acceptance command runs it") && measured === "",
  `${contradiction.slice(0, 60)} | ${unmeasured.slice(0, 80)} | ${measured.slice(0, 60)}`,
);

const description = "The feature works for real.\nDone when:\n- feature.txt says real\nManual checks when merging:\n- Try it on a real phone\n\nRefs #1";
const acceptanceTask = await orchestrator.createTask({ ...draft, title: "Acceptance fails until real", description, acceptance: [ACCEPTANCE] });
const gateTask = await orchestrator.createTask({ ...draft, title: "Gate fails once", description: "x", acceptance: [ACCEPTANCE] });
const stuckTask = await orchestrator.createTask({ ...draft, title: "Never makes progress", description: "x", acceptance: [ACCEPTANCE] });
const passingTask = await orchestrator.createTask({ ...draft, title: "Check already passes", description: "x", acceptance: [GATE] });
const planned = { ...draft, description: "x", mode: { kind: "workflow" as const, workflowId: "plan-dev-review" } };
const deadEndTask = await orchestrator.createTask({ ...planned, title: "Plan finds a dead end", acceptance: [ACCEPTANCE] });
const criteriaTask = await orchestrator.createTask({ ...planned, title: "Plan writes criteria", acceptance: [ACCEPTANCE] });
const personTask = await orchestrator.createTask({ ...planned, title: "Plan needs a person", acceptance: [ACCEPTANCE] });
const issueTask = await orchestrator.createTask({ ...draft, title: "Needs an issue", description: "Make the feature real.\nDone when:\n- feature.txt says real", acceptance: [ACCEPTANCE] });
const partTask = await orchestrator.createTask({ ...draft, title: "Review proves only part", description: "Chat answers greetings.\n\nXong khi:\n- asking hi answers hello\n- asking bye answers goodbye\n\nKiểm tra khi merge:\n- none", acceptance: [ACCEPTANCE] });
const sameGapTask = await orchestrator.createTask({ ...draft, title: "Same goal gap", description: "x", goal: { condition: "the check passes", rounds: 8 } });
const ids = [sameGapTask.id, acceptanceTask.id, gateTask.id, stuckTask.id, deadEndTask.id, criteriaTask.id, personTask.id, issueTask.id, partTask.id];

const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
const checkDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < checkDeadline && ![...ids, passingTask.id].map(byId).every((task) => task.isChecked && task.stage !== "checking")) await sleep(200);
const alreadyPassing = byId(passingTask.id);
check(
  "the supervisor only judges risk and the commit: a task whose command already passes before the change is not sent back, and nothing waits for a person",
  alreadyPassing.stage === "on-hold" && !alreadyPassing.isUnclear && alreadyPassing.readinessNote === "clear" && supervisorPrompts.every((prompt) => prompt.includes("never sent back") && !prompt.includes("Readiness:")) && !existsSync(join(WORK, "tasks", acceptanceTask.id, "acceptance-at-base.md")),
  `stage=${alreadyPassing.stage} note=${alreadyPassing.readinessNote} unclear=${alreadyPassing.isUnclear}`,
);
const withIssue = byId(issueTask.id);
const fakeIssues = existsSync(join(WORK, "fake-issues.json")) ? (JSON.parse(readFileSync(join(WORK, "fake-issues.json"), "utf8")) as Array<{ number: number; title: string }>) : [];
check(
  "when the repository requires an issue and the task names none, Agent Fleet creates one and links it instead of asking",
  fakeIssues.length === 1 && fakeIssues[0]?.title === "Needs an issue" && withIssue.description.endsWith(`Refs #${fakeIssues[0]?.number}`) && (withIssue.readinessNote ?? "").includes(`đã tạo issue #${fakeIssues[0]?.number}`) && byId(acceptanceTask.id).description === description,
  `issues=${JSON.stringify(fakeIssues)} note=${withIssue.readinessNote}`,
);
await orchestrator.startTasks(ids);
const isSettled = (task: Task) => ["done", "failed", "on-hold"].includes(task.stage) && !task.recovery;
const deadline = Date.now() + DEADLINE_MS;
while (Date.now() < deadline) {
  orchestrator.pumpTasks();
  if (ids.map(byId).every(isSettled)) break;
  await sleep(300);
}

const accepted = byId(acceptanceTask.id);
const fixPrompt = devPrompts.find((prompt) => prompt.title === "Acceptance fails until real" && prompt.text.includes("These failed and must pass"));
check(
  "an acceptance command that fails sends the work back even though the developer and QC said it passed, and passes on the next round",
  accepted.stage === "done" && devRounds.get("Acceptance fails until real") === 2 && fixPrompt?.text.includes(ACCEPTANCE) === true && accepted.verification?.passed === true,
  `stage=${accepted.stage} devRounds=${devRounds.get("Acceptance fails until real")} verification=${JSON.stringify(accepted.verification?.failures)}`,
);
const firstDev = devPrompts.find((prompt) => prompt.title === "Acceptance fails until real");
const proofDirectory = join(WORK, "tasks", acceptanceTask.id, "proof");
check(
  "the developer is told which commands Agent Fleet runs itself, not to run the gates, and to prove each criterion with a screenshot, a curl call or a script saved in the task's proof folder",
  firstDev?.text.includes("Agent Fleet itself runs the task's acceptance commands") === true && firstDev.text.includes(`gates itself: \`${GATE}\``) && firstDev.text.includes("Do not run them yourself") && firstDev.text.includes("waits up to 60 minutes") && firstDev.text.includes("1. feature.txt says real") && firstDev.text.includes("- Ảnh chụp") && firstDev.text.includes("- curl") && firstDev.text.includes("- Script") && firstDev.text.includes(proofDirectory) && firstDev.text.includes("msedge.exe") && firstDev.text.includes("Open the image with Read") && firstDev.text.includes("never wait for a person") && !firstDev.text.includes("acceptance-at-base.md"),
  "",
);
check(
  "the proof folder exists before every developer run that is asked to save evidence in it",
  proofFolderReady.length > 0 && proofFolderReady.every(Boolean),
  JSON.stringify(proofFolderReady),
);
check(
  "the planner, the developer and QC are told to prove each criterion with its own few cases run once, and to run a whole eval suite or a slow command only once at the end",
  planPrompts.every((prompt) => prompt.includes("only the questions or requests that case is about (three to five), run once")) && firstDev?.text.includes("run only the quick check of the criterion you are changing") === true && firstDev.text.includes("never repeat a slow command in a loop") && firstDev.text.includes("Run them yourself once, at the end") && (reviewPrompts.find((prompt) => prompt.title === "Acceptance fails until real")?.text ?? "").includes("run a whole eval suite at most once"),
  "",
);
check(
  "a task with criteria loops until each one is proven in proof.md, for up to 8 rounds",
  firstDev?.text.startsWith("/goal ") === true && firstDev.text.includes(join(proofDirectory, "proof.md")) && firstDev.text.includes("a screenshot you opened and checked"),
  firstDev?.text.slice(0, 200) ?? "",
);
const verificationText = accepted.verification ? readFileSync(accepted.verification.path, "utf8") : "";
check("checks run with UTF-8 output, so Vietnamese prints", verificationText.includes("Tiếng Việt in ra được"), verificationText.slice(0, 160).replace(/\n/g, " | "));
check("a gate that already fails at the base commit does not count against the task", accepted.verification?.passed === true && verificationText.includes("existing failure"), JSON.stringify(accepted.verification?.failures));
const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8")) as Array<{ title: string; body: string }>;
const body = ledger.find((pr) => pr.body.includes("Try it on a real phone"))?.body ?? "";
check(
  "the pull request opens with each criterion, its result, what was tried and the evidence, says where the screenshot is instead of embedding it, then lists what only a person can do as boxes",
  body.indexOf("## Tiêu chí hoàn thành") >= 0 && body.indexOf("## Tiêu chí hoàn thành") < body.indexOf("## Cần người làm") && body.includes("### 1. feature.txt says real") && body.includes("**Kết quả:** Đạt") && body.includes("feature: real") && body.includes(`_(Trang chủ hiện chữ real: ảnh chụp xem trong Agent Fleet, task ${acceptanceTask.id.slice(0, 8)} → Tiêu chí hoàn thành)_`) && !body.includes("qc/1-home.png") && !body.includes("REVIEW-TITLE-MUST-NOT-LEAK") && body.split("## Tiêu chí hoàn thành").length === 2 && body.includes("<summary>Checks Agent Fleet ran itself (full output)</summary>") && body.includes("- [ ] Try it on a real phone") && body.includes("- [ ] Try it once against the running server") && !body.includes("## Manual checks"),
  body.split("\n").filter((line) => line.startsWith("## ") || line.startsWith("- [") || line.startsWith("<summary>") || line.startsWith("_(")).join(" | "),
);
const documents = await orchestrator.getTaskDocuments(acceptanceTask.id);
check(
  "QC writes plain steps a person follows on the deployed app for each criterion, and the pull request shows them after the proof as boxes that never hold the merge",
  body.indexOf("## Cách người dùng kiểm thử") > body.indexOf("## Tiêu chí hoàn thành") && body.indexOf("## Cách người dùng kiểm thử") < body.indexOf("## Cần người làm") && body.includes("- Bước: 1. Mở trang chủ") && body.includes("không chặn merge") && JSON.stringify(openManualChecksOf(body)).includes("Đã kiểm") === false && (reviewPrompts.find((prompt) => prompt.title === "Acceptance fails until real")?.text ?? "").includes("`## Cách người dùng kiểm thử`"),
  body.split("\n").filter((line) => line.startsWith("## ")).join(" | "),
);
check(
  "the app gets QC's screenshot from the task folder as an image it can show, and only images under qc/ or proof/ are read",
  documents.images["qc/1-home.png"]?.startsWith("data:image/png;base64,") === true && JSON.stringify(localImagesOf("![a](qc/1.png) ![b](../secret.png) ![c](https://x.invalid/c.png) ![d](proof/2-api.png)")) === JSON.stringify(["qc/1.png", "proof/2-api.png"]),
  Object.keys(documents.images).join(", "),
);
const acceptanceReview = reviewPrompts.find((prompt) => prompt.title === "Acceptance fails until real")?.text ?? "";
check(
  "QC is told to test every criterion itself (screenshot it opens, curl, script), save its own evidence, and write each result with that evidence",
  acceptanceReview.includes("You are QC") && acceptanceReview.includes("test every criterion yourself") && acceptanceReview.includes("open the image with Read") && acceptanceReview.includes(join(WORK, "tasks", acceptanceTask.id, "qc")) && acceptanceReview.includes("`## Tiêu chí hoàn thành`") && acceptanceReview.includes("1. feature.txt says real") && acceptanceReview.includes("`**Bằng chứng:**`") && acceptanceReview.includes("Cần người làm") && acceptanceReview.includes("a rule you cannot quote does not exist") && !acceptanceReview.includes("## Added checks") && planPrompts.every((prompt) => prompt.includes("a test file being there or not is never a finding")),
  "",
);
const part = byId(partTask.id);
check(
  "QC leaving a criterion not met is blocking even when it says clear, and the task lands once every criterion works",
  part.stage === "done" && reviewRounds.get("Review proves only part") === 2 && devRounds.get("Review proves only part") === 2 && devPrompts.some((prompt) => prompt.title === "Review proves only part" && prompt.text.includes("make every criterion marked Chưa đạt work")),
  `stage=${part.stage} reviewRounds=${reviewRounds.get("Review proves only part")} devRounds=${devRounds.get("Review proves only part")}`,
);
check(
  "criteria are read from a Vietnamese 'Xong khi' list and stop at the next heading",
  JSON.stringify(criteriaOf("x\n\nXong khi:\n- a\n- b\n\nKiểm tra khi merge:\n- none")) === JSON.stringify(["a", "b"]) && JSON.stringify(criteriaOf("Done when:\n- c\nManual checks when merging:\n- d")) === JSON.stringify(["c"]),
  JSON.stringify(criteriaOf("Done when:\n- c\nManual checks when merging:\n- d")),
);

const gated = byId(gateTask.id);
check("a failing repository gate sends the work back, and the task lands once it passes", gated.stage === "done" && devRounds.get("Gate fails once") === 2, `stage=${gated.stage} devRounds=${devRounds.get("Gate fails once")}`);

const stuck = byId(stuckTask.id);
check(
  "the same failing checks three rounds in a row stop the loop well before the 20-round limit, without handing the task to a person",
  stuck.stage === "failed" && (devRounds.get("Never makes progress") ?? 0) <= 4 && (stuck.verification?.repeats ?? 0) >= 2 && stuck.needsPerson === null,
  `stage=${stuck.stage} devRounds=${devRounds.get("Never makes progress")} repeats=${stuck.verification?.repeats} needsPerson=${stuck.needsPerson} reason=${(stuck.failureReason ?? "").slice(0, 100)}`,
);

const deadEnd = byId(deadEndTask.id);
const deadEndBody = ledger.find((pr) => pr.body.includes("Give the answering agent the new data"))?.body ?? "";
check(
  "the planner decides a dead end itself, the task goes on, and the decision is recorded and written into the pull request",
  deadEnd.stage === "done" && deadEnd.decisions.some((decision) => decision.by === "planner" && decision.note.startsWith("Give the answering agent the new data")) && deadEndBody.includes("By the planner: Give the answering agent the new data") && planPrompts.some((prompt) => prompt.includes("## Real path") && prompt.includes("## Tiêu chí") && prompt.includes("## Decisions") && prompt.includes("## Cần người làm") && prompt.includes("never sent back") && !prompt.includes("## Needs a person") && !prompt.includes("## Acceptance commands")),
  `stage=${deadEnd.stage} decisions=${JSON.stringify(deadEnd.decisions.map((decision) => `${decision.by}:${decision.note.slice(0, 40)}`))}`,
);
const withCriteria = byId(criteriaTask.id);
const criteriaDev = devPrompts.find((prompt) => prompt.title === "Plan writes criteria")?.text ?? "";
const criteriaReview = reviewPrompts.find((prompt) => prompt.title === "Plan writes criteria")?.text ?? "";
check(
  "the planner's plain-language criteria, each with how it is shown, become the task's criteria that the developer proves and QC checks one by one",
  withCriteria.stage === "done" && withCriteria.criteria.length === 2 && withCriteria.criteria[0] === "Khách chưa đăng nhập mở trang chủ thấy chữ real — Bằng chứng: Ảnh chụp trang chủ khi chưa đăng nhập" && criteriaDev.includes("2. Gọi GET /feature trả về real — Bằng chứng: curl GET /feature") && criteriaReview.includes("1. Khách chưa đăng nhập mở trang chủ thấy chữ real"),
  `stage=${withCriteria.stage} criteria=${JSON.stringify(withCriteria.criteria)}`,
);
check(
  "a criterion QC marks Cần người làm does not block the task",
  withCriteria.stage === "done" && reviewRounds.get("Plan writes criteria") === 1,
  `reviewRounds=${reviewRounds.get("Plan writes criteria")}`,
);
const person = byId(personTask.id);
const personBody = ledger.find((pr) => pr.body.includes("Add the embedding key"))?.body ?? "";
check(
  "what no agent can do never stops the task: the agents do the rest and the pull request lists it for the person merging",
  person.stage === "done" && person.personTodos.includes("Add the embedding key to the repository's .env") && personBody.includes("- [ ] Add the embedding key to the repository's .env") && devRounds.get("Plan needs a person") === 1,
  `stage=${person.stage} todos=${JSON.stringify(person.personTodos)}`,
);
check(
  "every task is planned first, even in a workflow without a plan step",
  planPrompts.some((prompt) => prompt.includes('"Gate fails once"')) && planPrompts.some((prompt) => prompt.includes('"Needs an issue"')) && byId(issueTask.id).stage === "done",
  `${planPrompts.length} plan prompt(s), issue task ${byId(issueTask.id).stage}`,
);
check(
  "plan sections are read: None means nothing, and the criteria and the work for a person are taken as lines",
  planDecisionsOf("## Decisions\n- None\n").length === 0 && personTodosOf("## Cần người làm\n- None\n").length === 0 && JSON.stringify(personTodosOf("## Cần người làm\n- Thêm key\n\nSummary: x\nVerdict: clear")) === JSON.stringify(["Thêm key"]) && JSON.stringify(planCriteriaOf(CRITERIA_PLAN)) === JSON.stringify(withCriteria.criteria),
  "",
);

check(
  "the developer is pointed at the repository's own rules; keeping tests is left to the task or a quoted rule",
  firstDev?.text.includes(".claude/skills/gf-fleet-task/SKILL.md") === true && firstDev.text.includes("fix the code, not the test") && firstDev.text.includes("is up to the task or a repository rule you can quote") && !firstDev.text.includes("keep them in the repository"),
  "",
);
const diagnosis = diagnosisPrompts.find((prompt) => prompt.includes("Never makes progress")) ?? "";
const developerLogPath = /The developer's last run, as a log of what it said and ran, newest last: (.+?developer-log\.md)\./.exec(diagnosis)?.[1] ?? "";
const developerLog = developerLogPath && existsSync(developerLogPath) ? readFileSync(developerLogPath, "utf8") : "";
check(
  "the diagnosis gets the output Agent Fleet ran itself and the developer's run log, and must back every claim about the developer with a line of it",
  diagnosis.includes("run by Agent Fleet itself just now") && diagnosis.includes("verification.md") && diagnosis.includes("as unverified") && developerLog.includes("said: Ran the acceptance command for Never makes progress") && diagnosis.includes("never say it could not"),
  `${diagnosisPrompts.length} diagnosis run(s), log ${developerLog.length} chars`,
);
const accountLine = "- Consumer (khách thuê): login `EVAL_CONSUMER_PHONE`, password `EVAL_PASSWORD`";
const withAccounts = [planPrompts.find((prompt) => prompt.includes('"Plan writes criteria"')), devPrompts.find((prompt) => prompt.title === "Plan writes criteria")?.text, reviewPrompts.find((prompt) => prompt.title === "Plan writes criteria")?.text];
const teamWith = (account: object) => JSON.stringify({ version: 1, agents: [], workflows: [], repositories: [{ name: "calc", testAccounts: [account] }] });
let refusedValue = "";
try {
  resolveTeamFile(teamWith({ who: "Consumer", login: "0985308272", password: "EVAL_PASSWORD" }), join(WORK, "team.json"), [{ id: "p1", name: "calc", repoPath: REPO }]);
} catch (error) {
  refusedValue = error instanceof Error ? error.message : String(error);
}
const resolved = resolveTeamFile(teamWith({ who: "Consumer", login: "EVAL_CONSUMER_PHONE", password: "EVAL_PASSWORD" }), join(WORK, "team.json"), [{ id: "p1", name: "calc", repoPath: REPO }]);
check(
  "test accounts named in the team file reach the planner, the developer and QC by variable name only, with how to sign in, and a value written in place of a name is refused",
  withAccounts.every((text) => (text ?? "").includes(accountLine) && (text ?? "").includes("never print these values") && (text ?? "").includes("real sign-in API")) && refusedValue.includes("must be the name of a variable in .env") && JSON.stringify(resolved.repositories[0]?.testAccounts) === JSON.stringify([{ who: "Consumer", loginEnv: "EVAL_CONSUMER_PHONE", passwordEnv: "EVAL_PASSWORD" }]),
  `${withAccounts.map((text) => (text ?? "").includes(accountLine)).join(",")} | ${refusedValue.slice(0, 120)}`,
);
const finishedRuns = orchestrator.listRuns().filter((run) => run.status !== "running" && run.status !== "queued" && run.finishedAt);
const turnLabels = [...events.values()].flat().filter((event) => event.kind === "result").length;
check(
  "a run shows Finished only once its process has exited; a turn that ends while it keeps working says so instead",
  finishedRuns.length > 0 && finishedRuns.every((run) => run.lastActivity === `Finished: ${run.status}`) && turnLabels > 0,
  [...new Set(finishedRuns.map((run) => run.lastActivity))].join(" | "),
);
const sameGap = byId(sameGapTask.id);
const sameGapRun = orchestrator.listRuns().find((run) => run.taskId === sameGapTask.id && run.role === "dev");
check(
  "a goal check that names the same gap two rounds in a row stops the loop at once and hands the task to its recovery, not to a person",
  sameGapRun?.status === "succeeded" && sameGapRun.goalOutcome === "not-met" && (sameGapRun.goalFeedback ?? "").includes("same gap two rounds in a row") && sameGap.diagnosesUsed >= 1 && !sameGap.isStoppedByPerson && sameGap.needsPerson === null,
  `run=${sameGapRun?.status}/${sameGapRun?.goalOutcome} stage=${sameGap.stage} diagnoses=${sameGap.diagnosesUsed} stop=${sameGap.stopKind} stoppedByPerson=${sameGap.isStoppedByPerson}`,
);
check(
  "the developer and QC are told that a difference within an eval's own spread is model noise, not a regression",
  firstDev?.text.includes("is noise, not a regression; do not chase it") === true && (reviewPrompts.find((prompt) => prompt.title === "Acceptance fails until real")?.text ?? "").includes("is model noise and never a finding"),
  "",
);
const plannerNotes = Array.from({ length: 11 }, (_, index) => ({ by: "planner" as const, note: `Planner choice ${index}: ${"keep the frames in data/answers/frames.yaml and reuse ParamSpec ".repeat(4)}`, reason: null, at: "2026-12-07T00:00:00Z" }));
const personNote = { by: "person" as const, note: "Use the profile stage when it exists.", reason: null, at: "2026-12-07T00:00:00Z" };
const withPlanner = fullGoal("Every criterion is proven.", plannerNotes);
const withPerson = fullGoal("Every criterion is proven.", [...plannerNotes, personNote]);
check(
  "the planner's decisions stay out of the /goal text, so many of them never push it past the limit; a person's or the rescuer's decision still goes in",
  withPlanner === fullGoal("Every criterion is proven.", []) && withPerson.includes("Use the profile stage when it exists.") && !withPerson.includes("Planner choice") && withPerson.length <= GOAL_CONDITION_LIMIT,
  `${withPlanner.length} / ${withPerson.length} characters`,
);
const slowTask = await orchestrator.createTask({ ...draft, hold: false, title: "Slow acceptance check", description: "x", acceptance: [SLOW_ACCEPTANCE] });
const slowDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < slowDeadline && !(byId(slowTask.id).stage === "reviewing" && byId(slowTask.id).isChecking === true)) {
  orchestrator.pumpTasks();
  await sleep(100);
}
const verifyingSince = Date.now();
const stageWhileVerifying = byId(slowTask.id).stage;
const checkingWhileVerifying = byId(slowTask.id).isChecking === true;
await orchestrator.createTask({ ...draft, hold: false, title: "Neighbour waiting for a slot", description: "x", acceptance: [] });
const neighbourDeadline = Date.now() + 5000;
while (Date.now() < neighbourDeadline && !devStartedAt.has("Neighbour waiting for a slot")) {
  orchestrator.pumpTasks();
  await sleep(100);
}
const neighbourStartedWhileVerifying = devStartedAt.has("Neighbour waiting for a slot") && !reviewPrompts.some((prompt) => prompt.title === "Slow acceptance check");
const reviewDeadline = Date.now() + 20_000;
while (Date.now() < reviewDeadline && !reviewPrompts.some((prompt) => prompt.title === "Slow acceptance check")) {
  orchestrator.pumpTasks();
  await sleep(200);
}
const isCheckingClearedAtReview = reviewPrompts.some((prompt) => prompt.title === "Slow acceptance check") && byId(slowTask.id).isChecking === false;
check(
  "while one task's acceptance commands run before its review, it is marked as being checked (the Dev done column) and another task still starts in a free slot",
  stageWhileVerifying === "reviewing" && checkingWhileVerifying && neighbourStartedWhileVerifying && isCheckingClearedAtReview,
  `stage=${stageWhileVerifying} neighbour started after ${devStartedAt.has("Neighbour waiting for a slot") ? (devStartedAt.get("Neighbour waiting for a slot") ?? 0) - verifyingSince : "never"} ms, slow review started=${reviewPrompts.some((prompt) => prompt.title === "Slow acceptance check")}`,
);
const conflictOrigin = join(WORK, "conflict-origin.git");
const conflictSeed = join(WORK, "conflict-seed");
const conflictWork = join(WORK, "conflict-work");
git(WORK, "init", "-q", "--bare", "-b", "main", conflictOrigin);
mkdirSync(conflictSeed);
git(conflictSeed, "init", "-q", "-b", "main");
writeFileSync(join(conflictSeed, "shared.txt"), "base\n");
git(conflictSeed, "add", "-A");
git(conflictSeed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "base");
git(conflictSeed, "remote", "add", "origin", conflictOrigin);
git(conflictSeed, "push", "-q", "origin", "main");
git(conflictSeed, "checkout", "-q", "-b", "feature");
writeFileSync(join(conflictSeed, "shared.txt"), "feature side\n");
git(conflictSeed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-am", "feature");
git(conflictSeed, "push", "-q", "origin", "feature");
git(conflictSeed, "checkout", "-q", "main");
writeFileSync(join(conflictSeed, "shared.txt"), "main side\n");
git(conflictSeed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-am", "main moved");
git(conflictSeed, "push", "-q", "origin", "main");
git(WORK, "clone", "-q", "--branch", "feature", conflictOrigin, conflictWork);
git(conflictWork, "config", "user.name", "t");
git(conflictWork, "config", "user.email", "t@example.invalid");
const conflictedFiles = await systemLandingGit.mergeForResolution(conflictWork, "main", "Merge main into the pull request branch");
const unmerged = git(conflictWork, "diff", "--name-only", "--diff-filter=U");
const markersLeft = readFileSync(join(conflictWork, "shared.txt"), "utf8").includes("<<<<<<<");
const mergeHeadAfterPrepare = git(conflictWork, "rev-parse", "-q", "--verify", "MERGE_HEAD");
let secondMerge: string[] | string = "unset";
try {
  secondMerge = await systemLandingGit.mergeForResolution(conflictWork, "main", "Merge main into the pull request branch");
} catch (error) {
  secondMerge = error instanceof Error ? error.message : String(error);
}
writeFileSync(join(conflictWork, "shared.txt"), "feature side\n");
const conflictBase = git(conflictWork, "rev-parse", "origin/feature");
const hasMergeCommit = await systemLandingGit.commitAll(conflictWork, "fix: resolve conflicts with main", conflictBase);
const parents = git(conflictWork, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length - 1;
let isStillMerging = true;
try {
  git(conflictWork, "rev-parse", "-q", "--verify", "MERGE_HEAD");
} catch {
  isStillMerging = false;
}
let thirdMerge: string[] | string = "unset";
try {
  thirdMerge = await systemLandingGit.mergeForResolution(conflictWork, "main", "Merge main into the pull request branch");
} catch (error) {
  thirdMerge = error instanceof Error ? error.message : String(error);
}
check(
  "a later round on a worktree still mid-merge does not merge again, and landing ends the merge with a two-parent commit even when the resolution equals the branch's own file; an already merged base is not merged again",
  JSON.stringify(secondMerge) === "[]" && hasMergeCommit && parents === 2 && !isStillMerging && JSON.stringify(thirdMerge) === "[]",
  `second=${JSON.stringify(secondMerge)} committed=${hasMergeCommit} parents=${parents} stillMerging=${isStillMerging} third=${JSON.stringify(thirdMerge)}`,
);
check(
  "a conflict merge prepared for an agent leaves the markers in the files but nothing unmerged in git, since agents cannot run git to mark it resolved",
  JSON.stringify(conflictedFiles) === JSON.stringify(["shared.txt"]) && unmerged === "" && markersLeft && mergeHeadAfterPrepare !== "",
  `conflicted=${JSON.stringify(conflictedFiles)} unmerged=${JSON.stringify(unmerged)}`,
);
const fencedReview = [
  "## Tiêu chí hoàn thành",
  "",
  "### 1. Hỏi gia hạn",
  "",
  "**Kết quả:** Đạt",
  "",
  "**Bằng chứng:**",
  "",
  "```",
  "## Gia hạn bị từ chối",
  "### not a criterion",
  "```",
  "",
  "### 2. Hỏi trả phòng",
  "",
  "**Kết quả:** Đạt",
  "",
  "## Cần người làm",
  "- None",
  "",
  "Verdict: clear",
].join("\n");
check(
  "a heading-like line inside copied program output (a code fence) does not cut the proof section, so every criterion after it is still counted",
  proofGapOf(fencedReview, ["Hỏi gia hạn", "Hỏi trả phòng"]) === null,
  String(proofGapOf(fencedReview, ["Hỏi gia hạn", "Hỏi trả phòng"])),
);
const globalSkills = join(WORK, "global-skills");
for (const skill of ["gf-write-requirement", "gf-fleet-task"]) {
  mkdirSync(join(globalSkills, skill), { recursive: true });
  writeFileSync(join(globalSkills, skill, "SKILL.md"), `---\nname: ${skill}\n---\nGENERAL ${skill}\n`);
}
const guide = await readTaskWritingGuide(globalSkills, REPO);
const general = await readTaskWritingGuide(globalSkills, null);
check(
  "the task-writing guide uses the repository's own gf-fleet-task skill when it has one, and the general one otherwise",
  guide.find((section) => section.skill === "gf-fleet-task")?.content?.includes("PROJECT-RULE-42") === true && guide.find((section) => section.skill === "gf-write-requirement")?.content === "GENERAL gf-write-requirement" && general.find((section) => section.skill === "gf-fleet-task")?.content === "GENERAL gf-fleet-task",
  guide.map((section) => `${section.skill}: ${section.content?.slice(0, 40)}`).join(" | "),
);

const facts = { isDraft: false, labels: [], mergeable: "MERGEABLE" as const, checks: "passing" as const, failingChecks: [], reviewedSha: "a", headSha: "a", reviewVerdict: "clear" as const, reviewError: null, reviewSummary: null, protectedPaths: [], fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, baseRef: "dev" };
const open = openManualChecksOf("x\n\n## Cần người làm\n\nViệc agent không làm được.\n\n- [ ] Try it on a real phone\n- [x] Run the eval\n");
const ticked = openManualChecksOf("## Manual checks for the person merging\n\n- [x] Try it on a real phone\n");
const waiting = decide({ ...facts, manualChecks: open } as never);
const ready = decide({ ...facts, manualChecks: ticked } as never);
check("the PR worker keeps a pull request whose Cần người làm boxes are unticked, and merges once they are ticked", waiting.decision === "needs-human" && ready.decision === "would-merge" && open.length === 1, `${waiting.decision} / ${ready.decision}`);

const afterMergeOnly = decide({ ...facts, manualChecks: ["Sau khi merge, restart container assistant", "After merge, reinstall the skill (`npm run gf:update`)"] } as never);
const mixed = decide({ ...facts, manualChecks: ["After merge, reinstall the skill", "Try it once on a real phone"] } as never);
check(
  "a step to do after merging does not hold the merge; it is passed on as a note, while a real check before merging still waits",
  afterMergeOnly.decision === "would-merge" && afterMergeOnly.reasons.some((reason) => reason.startsWith("After merging, for whoever deploys: Sau khi merge, restart container assistant")) && mixed.decision === "needs-human" && !mixed.reasons[0]?.includes("reinstall") && mixed.reasons[0]?.includes("real phone") === true,
  `${afterMergeOnly.decision}: ${afterMergeOnly.reasons.join(" / ")} | ${mixed.decision}: ${mixed.reasons.join(" / ")}`,
);

const twoChecks = ["Run `node tools/validate-skills.js` and confirm no new error.", "Try it once on a real phone"];
const agentReport = "# Review\n\n## Manual checks done\n- Run `node tools/validate-skills.js` and confirm no new error\n  validate-skills: 0 errors\n- Something that was never asked\n\nSummary: Ổn.\nVerdict: clear\n";
const agentDone = manualChecksDoneOf(agentReport, twoChecks);
const partly = decide({ ...facts, manualChecks: twoChecks, manualChecksDone: agentDone } as never);
const fully = decide({ ...facts, manualChecks: twoChecks, manualChecksDone: twoChecks } as never);
check(
  "manual checks the review agent did with real output no longer wait for a person; only the rest do, and a check nobody asked for is ignored",
  JSON.stringify(agentDone) === JSON.stringify([twoChecks[0]]) && partly.decision === "needs-human" && partly.reasons[0]?.includes("real phone") === true && !partly.reasons[0]?.includes("validate-skills") && (partly.reasons[1] ?? "").includes("validate-skills") && fully.decision === "would-merge",
  `${JSON.stringify(agentDone)} | ${partly.decision}: ${partly.reasons.join(" / ")} | ${fully.decision}`,
);

const writerReply = 'An unmatched { here. I looked at {the log} first.\n```json\n{"canFix": true, "title": "Fix {lint} on #5", "blocker": null}\n```\nThen {"note": "x"} is extra';
let thrown = "";
let parsedReply: unknown = null;
let parsedBroken: unknown = "unset";
try {
  const writtenShape = {
    safeParse: (value: unknown) => {
      const candidate = value as { canFix?: unknown; title?: unknown };
      return typeof candidate.canFix === "boolean" && typeof candidate.title === "string" ? { success: true as const, data: candidate as { canFix: boolean; title: string } } : { success: false as const };
    },
  };
  parsedReply = lastMatchingIn(writerReply, writtenShape);
  parsedBroken = lastMatchingIn('{"canFix": true, "title": "cut off', writtenShape);
} catch (error) {
  thrown = error instanceof Error ? error.message : String(error);
}
check(
  "a writer reply with prose and several brace blocks, one of them extra, yields the object matching the expected shape without throwing (a parse error crashed the daemon), and a cut-off reply reads as nothing",
  thrown === "" && (parsedReply as { canFix?: boolean; title?: string } | null)?.canFix === true && (parsedReply as { title?: string }).title === "Fix {lint} on #5" && parsedBroken === null,
  `${thrown} ${JSON.stringify(parsedReply)} ${JSON.stringify(parsedBroken)}`,
);

const failed = results.filter((passed) => !passed).length;
log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
