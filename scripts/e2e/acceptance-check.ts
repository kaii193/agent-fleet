import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { AgentProfile, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { decide, manualChecksDoneOf, openManualChecksOf } from "../../packages/daemon/src/pr-reviewer.ts";
import { BASELINE_NOTE_PREFIX, planAcceptanceOf, planDecisionsOf, planNeedsPersonOf } from "../../packages/daemon/src/task-coordinator.ts";
import { criteriaOf } from "../../packages/shared/src/acceptance-proof.ts";
import { lastMatchingIn } from "../../packages/daemon/src/json-block.ts";
import { readTaskWritingGuide } from "../../packages/mcp/src/writing-guide.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-acceptance-check");
const BARE = join(WORK, "origin.git");
const REPO = join(WORK, "calc");
const DEADLINE_MS = 180_000;
const ACCEPTANCE = "node accept.mjs";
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
const reviewRounds = new Map<string, number>();
let idCounter = 0;
const input_events: RunEvent[] = [];

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

function act(role: string, title: string, text: string, worktree: string): string {
  if (role === "supervise") {
    supervisorPrompts.push(text);
    return "Readiness: ready\nRisk: low\nCommit: feat(calc): make the feature real\nReasons: clear";
  }
  if (role === "plan") {
    planPrompts.push(text);
    const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1] ?? "";
    const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1] ?? "";
    const plans: Record<string, string> = {
      "Plan finds a dead end": "# Plan\n\n## Real path\nThe guest is stopped by the login wall before the answer.\n\n## Decisions\n- Give the answering agent the new data as well — the change never reached the answer a guest gets\n\n## Needs a person\n- None\n",
      "Planner replaces a passing check": "# Plan\n\n## Real path\nfeature.txt is read by accept.mjs.\n\n## Decisions\n- None\n\n## Acceptance commands\n- `node accept.mjs` checks that feature.txt says real\n\n## Needs a person\n- None\n",
      "Plan needs a person": "# Plan\n\n## Real path\nThe embedding API is called with a key the repository does not have.\n\n## Decisions\n- None\n\n## Needs a person\n- Add the embedding key to the repository's .env\n",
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
    const addsChecks = title === "Reviewer adds a check" && round === 1;
    const proofs: Record<string, string> = {
      "Acceptance fails until real": "## Tiêu chí hoàn thành\n\n### 1. feature.txt says real\n\n**Kết quả:** Đạt\n\n**Đã thử:** đọc tính năng sau khi sửa.\n\n**Thấy được:**\n> feature: real — Tiếng Việt in ra được\n\n<sub>Lệnh: `node accept.mjs`</sub>\n\n# Review: REVIEW-TITLE-MUST-NOT-LEAK\n\nReviewer notes that belong to the review only.\n\n",
      "Review proves only part": round === 1
        ? "## Tiêu chí hoàn thành\n\n### 1. asking hi answers hello\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi hi.\n\n**Thấy được:**\n> Hỏi: hi\n> Trả lời: hello\n\n### 2. asking bye answers goodbye\n\n**Kết quả:** Chưa đạt\n\n**Đã thử:** chưa có lệnh nào in câu trả lời.\n\n"
        : "## Tiêu chí hoàn thành\n\n### 1. asking hi answers hello\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi hi.\n\n**Thấy được:**\n> Hỏi: hi\n> Trả lời: hello\n\n### 2. asking bye answers goodbye\n\n**Kết quả:** Đạt\n\n**Đã thử:** khách hỏi bye.\n\n**Thấy được:**\n> Hỏi: bye\n> Trả lời: goodbye\n\n",
    };
    const proof = proofs[title] ?? "";
    const body = addsChecks
      ? "# Review\n\n## Added checks\n- `node accept.mjs --anchor` shows the anchor read from the block the model really receives\n- `node size.mjs` keeps the block at most 700 tokens\n- Show the answer by hand\n\nSummary: Cần chứng minh trên đường code thật.\nVerdict: blocking\n"
      : `# Review\n\n${proof}## Manual checks for the person merging\n- Try it once against the running server\n\nSummary: Ổn.\nVerdict: clear\n`;
    if (reviewPath) writeFileSync(reviewPath, body);
    return "done";
  }
  if (role !== "dev") return "done";
  devPrompts.push({ title, text });
  const round = (devRounds.get(title) ?? 0) + 1;
  devRounds.set(title, round);
  if (title === "Acceptance fails until real") writeFileSync(join(worktree, "feature.txt"), round === 1 ? "fake\n" : "real\n");
  if (title === "Gate fails once") {
    writeFileSync(join(worktree, "feature.txt"), "real\n");
    if (round === 1) writeFileSync(join(worktree, "lint-error.txt"), "x\n");
    else rmSync(join(worktree, "lint-error.txt"), { force: true });
  }
  if (title === "Never makes progress") writeFileSync(join(worktree, "feature.txt"), `fake ${round}\n`);
  if (title === "Reviewer adds a check" || title === "Plan finds a dead end" || title === "Planner replaces a passing check" || title === "Review proves only part") writeFileSync(join(worktree, "feature.txt"), "real\n");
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
      repositorySettings: [{ projectId: "p1", linkPaths: [], setupCommands: [], gates: [GATE, LEGACY_GATE], reviewRounds: 20, landing: "pr", targetBranch: "dev", allowedTargetBranches: [], mergeMethod: "squash" }],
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
const addedTask = await orchestrator.createTask({ ...draft, title: "Reviewer adds a check", description: "Keep the block at most 500 tokens.", acceptance: [ACCEPTANCE] });
const passingTask = await orchestrator.createTask({ ...draft, title: "Check already passes", description: "x", acceptance: [GATE] });
const planned = { ...draft, description: "x", mode: { kind: "workflow" as const, workflowId: "plan-dev-review" } };
const deadEndTask = await orchestrator.createTask({ ...planned, title: "Plan finds a dead end", acceptance: [ACCEPTANCE] });
const replacedTask = await orchestrator.createTask({ ...planned, title: "Planner replaces a passing check", acceptance: [GATE] });
const personTask = await orchestrator.createTask({ ...planned, title: "Plan needs a person", acceptance: [ACCEPTANCE] });
const noPlannerTask = await orchestrator.createTask({ ...draft, title: "No planner for a passing check", description: "x", acceptance: [GATE] });
const partTask = await orchestrator.createTask({ ...draft, title: "Review proves only part", description: "Chat answers greetings.\n\nXong khi:\n- asking hi answers hello\n- asking bye answers goodbye\n\nKiểm tra khi merge:\n- none", acceptance: [ACCEPTANCE] });
const ids = [acceptanceTask.id, gateTask.id, stuckTask.id, addedTask.id, deadEndTask.id, replacedTask.id, partTask.id];

const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
const checkDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < checkDeadline && ![...ids, passingTask.id, personTask.id, noPlannerTask.id].map(byId).every((task) => task.isChecked && task.stage !== "checking")) await sleep(200);
const alreadyPassing = byId(passingTask.id);
const baselinePath = join(WORK, "tasks", acceptanceTask.id, "acceptance-at-base.md");
check(
  "an acceptance command that already passes on the code before the change is caught at the readiness check and sent to a planner, before any work starts",
  alreadyPassing.stage === "on-hold" && alreadyPassing.isUnclear && (alreadyPassing.readinessNote ?? "").startsWith(BASELINE_NOTE_PREFIX) && (alreadyPassing.readinessNote ?? "").includes("already pass on the code before the change") && (alreadyPassing.readinessNote ?? "").includes(GATE) && alreadyPassing.devRunIds.length === 0,
  `stage=${alreadyPassing.stage} note=${(alreadyPassing.readinessNote ?? "").slice(0, 120)}`,
);
check(
  "an acceptance command that fails before the change lets the task through, and its output before the change is kept",
  byId(acceptanceTask.id).stage === "on-hold" && existsSync(baselinePath) && readFileSync(baselinePath, "utf8").includes("feature: missing"),
  `stage=${byId(acceptanceTask.id).stage} baseline=${existsSync(baselinePath)}`,
);
check(
  "the supervisor is told an acceptance command must check the content and fail before the change",
  supervisorPrompts.some((prompt) => prompt.includes("never only that an answer exists") && prompt.includes("on the code before the change")),
  `${supervisorPrompts.length} supervisor prompt(s)`,
);
await orchestrator.updateTask(passingTask.id, { title: alreadyPassing.title, description: alreadyPassing.description, goal: null, acceptance: [ACCEPTANCE], mode: alreadyPassing.mode, risk: alreadyPassing.risk, priority: alreadyPassing.priority, dependsOn: [], targetBranch: null, integrationBranch: null, parentId: null });
const recheckDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < recheckDeadline && !(byId(passingTask.id).isChecked && byId(passingTask.id).stage !== "checking")) await sleep(200);
check(
  "fixing a task sent back for its acceptance commands checks it again, and it waits in the queue once its command fails before the change",
  byId(passingTask.id).stage === "on-hold" && byId(passingTask.id).readinessNote === "clear",
  `stage=${byId(passingTask.id).stage} note=${byId(passingTask.id).readinessNote}`,
);
await orchestrator.startTasks([...ids, personTask.id, noPlannerTask.id]);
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
  "an acceptance command that fails sends the work back even though the developer and the reviewer said it passed, and passes on the next round",
  accepted.stage === "done" && devRounds.get("Acceptance fails until real") === 2 && fixPrompt?.text.includes(ACCEPTANCE) === true && accepted.verification?.passed === true,
  `stage=${accepted.stage} devRounds=${devRounds.get("Acceptance fails until real")} verification=${JSON.stringify(accepted.verification?.failures)}`,
);
const firstDev = devPrompts.find((prompt) => prompt.title === "Acceptance fails until real");
check(
  "the developer is told which commands Agent Fleet runs itself, to run the acceptance commands but not the gates, and that a background command may take up to 60 minutes",
  firstDev?.text.includes("Agent Fleet itself runs the task's acceptance commands") === true && firstDev.text.includes(ACCEPTANCE) && firstDev.text.includes(`gates itself: \`${GATE}\``) && firstDev.text.includes("Do not run them yourself") && firstDev.text.includes("acceptance-at-base.md") && firstDev.text.includes("waits up to 60 minutes"),
  "",
);
const verificationText = accepted.verification ? readFileSync(accepted.verification.path, "utf8") : "";
check("checks run with UTF-8 output, so Vietnamese prints", verificationText.includes("Tiếng Việt in ra được"), verificationText.slice(0, 160).replace(/\n/g, " | "));
check("a gate that already fails at the base commit does not count against the task", accepted.verification?.passed === true && verificationText.includes("existing failure"), JSON.stringify(accepted.verification?.failures));
const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8")) as Array<{ title: string; body: string }>;
const body = ledger.find((pr) => pr.body.includes("Try it on a real phone"))?.body ?? "";
check(
  "the pull request opens with each criterion in plain words, its result, what was tried and what was seen, then the manual checks as boxes, with the full check output folded away",
  body.indexOf("## Tiêu chí hoàn thành") >= 0 && body.indexOf("## Tiêu chí hoàn thành") < body.indexOf("## Manual checks") && body.includes("### 1. feature.txt says real") && body.includes("**Kết quả:** Đạt") && body.includes("> feature: real") && !body.includes("REVIEW-TITLE-MUST-NOT-LEAK") && body.split("## Tiêu chí hoàn thành").length === 2 && body.includes("<summary>Checks Agent Fleet ran itself (full output)</summary>") && body.includes("- [ ] Try it on a real phone") && body.includes("- [ ] Try it once against the running server"),
  body.split("\n").filter((line) => line.startsWith("## ") || line.startsWith("- [") || line.startsWith("<summary>")).join(" | "),
);
const acceptanceReview = reviewPrompts.find((prompt) => prompt.title === "Acceptance fails until real")?.text ?? "";
check(
  "the reviewer is given the task's criteria and asked for each one's real output, with the exact input and output for what a user asks or sees",
  acceptanceReview.includes("`## Tiêu chí hoàn thành`") && acceptanceReview.includes("1. feature.txt says real") && acceptanceReview.includes("> Hỏi: …") && acceptanceReview.includes("No command lines in it") && acceptanceReview.includes("a rule you cannot quote does not exist") && planPrompts.every((prompt) => prompt.includes("a test file being there or not is never a finding")),
  "",
);
const part = byId(partTask.id);
check(
  "a review that leaves a criterion unproven is blocking even when it says clear, and the task lands once every criterion has its proof",
  part.stage === "done" && reviewRounds.get("Review proves only part") === 2 && devRounds.get("Review proves only part") === 2,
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
  "the same failing checks three rounds in a row stop the loop well before the 20-round limit",
  stuck.stage === "failed" && (devRounds.get("Never makes progress") ?? 0) <= 4 && (stuck.verification?.repeats ?? 0) >= 2,
  `stage=${stuck.stage} devRounds=${devRounds.get("Never makes progress")} repeats=${stuck.verification?.repeats} reason=${(stuck.failureReason ?? "").slice(0, 100)}`,
);

const added = byId(addedTask.id);
const secondDev = devPrompts.filter((prompt) => prompt.title === "Reviewer adds a check")[1];
const addedVerification = added.verification ? readFileSync(added.verification.path, "utf8") : "";
check(
  "a check the reviewer adds as a command becomes an acceptance command Agent Fleet runs itself; one with a new number and one without a command are dropped",
  added.stage === "done" && JSON.stringify(added.acceptance) === JSON.stringify([ACCEPTANCE, "node accept.mjs --anchor"]) && added.decisions.length === 0 && secondDev?.text.includes("`node accept.mjs --anchor`") === true && addedVerification.includes("node accept.mjs --anchor`: **passed**"),
  `stage=${added.stage} acceptance=${JSON.stringify(added.acceptance)} decisions=${added.decisions.length}`,
);
const reviewText = reviewPrompts.find((prompt) => prompt.title === "Reviewer adds a check")?.text ?? "";
check(
  "the reviewer judges criteria on what the feature really produces and writes added checks as commands",
  reviewText.includes("read the answer it gives") && reviewText.includes("starts with the exact shell command in backticks") && reviewText.includes("acceptance-at-base.md"),
  "",
);

const personDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < personDeadline && ![personTask.id, noPlannerTask.id].map(byId).every((task) => task.stage === "needs-input" || task.stage === "failed")) await sleep(200);
const deadEnd = byId(deadEndTask.id);
const deadEndBody = ledger.find((pr) => pr.title.toLowerCase().includes("dead end") || pr.body.includes("Give the answering agent the new data"))?.body ?? "";
check(
  "the planner decides a dead end itself, the task goes on, and the decision is recorded and written into the pull request",
  deadEnd.stage === "done" && deadEnd.decisions.some((decision) => decision.by === "planner" && decision.note.startsWith("Give the answering agent the new data")) && deadEndBody.includes("By the planner: Give the answering agent the new data") && planPrompts.some((prompt) => prompt.includes("## Real path") && prompt.includes("## Decisions") && prompt.includes("## Needs a person") && prompt.includes("nobody answers questions")),
  `stage=${deadEnd.stage} decisions=${JSON.stringify(deadEnd.decisions.map((decision) => `${decision.by}:${decision.note.slice(0, 40)}`))}`,
);
const replaced = byId(replacedTask.id);
check(
  "when the acceptance commands already pass before the change, the planner replaces them, Agent Fleet checks the new ones fail before the change, and the task goes on",
  replaced.stage === "done" && JSON.stringify(replaced.acceptance) === JSON.stringify([ACCEPTANCE]) && replaced.decisions.some((decision) => decision.by === "planner" && decision.note.includes("Acceptance commands replaced by: `node accept.mjs`")) && readFileSync(join(WORK, "tasks", replacedTask.id, "acceptance-at-base.md"), "utf8").includes("The planner's commands"),
  `stage=${replaced.stage} acceptance=${JSON.stringify(replaced.acceptance)}`,
);
const person = byId(personTask.id);
check(
  "only what no agent can do stops the task for a person",
  person.stage === "needs-input" && (person.readinessNote ?? "").includes("Add the embedding key") && devRounds.get("Plan needs a person") === undefined,
  `stage=${person.stage} note=${(person.readinessNote ?? "").slice(0, 100)}`,
);
const noPlanner = byId(noPlannerTask.id);
check(
  "a task whose acceptance commands already pass gets a planner even in a workflow without one, and comes back to its author only when the planner does not replace them",
  noPlanner.stage === "needs-input" && planPrompts.some((prompt) => prompt.includes('"No planner for a passing check"')) && (noPlanner.readinessNote ?? "").includes("The planner did not replace the acceptance commands") && devRounds.get("No planner for a passing check") === undefined,
  `stage=${noPlanner.stage} note=${(noPlanner.readinessNote ?? "").slice(0, 160)}`,
);
check(
  "plan sections are read: None means nothing, commands are taken from backticks",
  planDecisionsOf("## Decisions\n- None\n").length === 0 && planNeedsPersonOf("## Needs a person\n- None\n").length === 0 && JSON.stringify(planAcceptanceOf("## Acceptance commands\n- `node a.mjs` proves x\n- no command here\n")) === JSON.stringify(["node a.mjs"]),
  "",
);

check(
  "the developer is pointed at the repository's own rules and asked for tests written from the acceptance criteria; keeping them is left to the task or a quoted rule",
  firstDev?.text.includes(".claude/skills/gf-fleet-task/SKILL.md") === true && firstDev.text.includes("write tests for the feature itself") && !firstDev.text.includes("Verify the change yourself with unit tests") && firstDev.text.includes("Write the tests from the task's acceptance criteria") && firstDev.text.includes("passing them is part of done") && firstDev.text.includes("is up to the task or a repository rule you can quote") && !firstDev.text.includes("keep them in the repository"),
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
const open = openManualChecksOf("x\n\n## Manual checks for the person merging\n\n- [ ] Try it on a real phone\n- [x] Run the eval\n");
const ticked = openManualChecksOf("## Manual checks for the person merging\n\n- [x] Try it on a real phone\n");
const waiting = decide({ ...facts, manualChecks: open } as never);
const ready = decide({ ...facts, manualChecks: ticked } as never);
check("the PR worker hands a pull request with unticked manual checks to a person, and merges once they are ticked", waiting.decision === "needs-human" && ready.decision === "would-merge" && open.length === 1, `${waiting.decision} / ${ready.decision}`);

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
