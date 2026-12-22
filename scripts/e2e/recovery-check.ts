import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const WORK = join(tmpdir(), "agent-fleet-recovery-check");
const BARE = join(WORK, "origin.git");
const REPO = join(WORK, "calc");
const DEADLINE_MS = 180_000;
const CHECK_COMMAND = `node -e "process.exit(require('fs').existsSync('broken.flag') ? 1 : 0)" # test`;
const TOOL_COMMAND = "node remove-file.mjs";
const REVIEW_SUMMARY = "Thay đổi ổn, không cần sửa.";
const ENVIRONMENT_SUMMARY = "Máy chưa bật database nên chưa chạy được kiểm tra; bật database rồi chạy lại.";
const REOPEN_NOTE = "The database check still fails on CI; add the missing fix.";
const SECRET = "sk-e2e-secret-0123456789abcdef";
process.env.AGENT_FLEET_GH = join(ROOT, "scripts", "e2e", "fake-gh.mjs");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const log = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const results: Array<{ name: string; passed: boolean }> = [];
const check = (name: string, passed: boolean, detail = "") => {
  results.push({ name, passed });
  log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
git(WORK, "init", "-q", "--bare", "-b", "main", BARE);
const seed = join(WORK, "seed");
mkdirSync(seed);
git(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n.env\n");
writeFileSync(join(seed, "shared.txt"), "base\n");
git(seed, "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
git(seed, "remote", "add", "origin", BARE);
git(seed, "push", "-q", "origin", "main", "main:dev");
git(WORK, "clone", "-q", BARE, REPO);
writeFileSync(join(REPO, ".env"), `# local keys\nAPI_KEY="${SECRET}"\nPORT=8080\n`);

const agents: AgentProfile[] = [
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: ["p1"], commandAllowlist: [CHECK_COMMAND, TOOL_COMMAND] },
  { id: "planner", name: "Planner", role: "plan", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [
  { id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] },
  { id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
  { id: "standard", name: "Standard", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
  { id: "high-risk", name: "High risk", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] },
];

const events = new Map<string, RunEvent[]>();
const goalPrompts: string[] = [];
const modelsByRole = new Map<string, Set<string>>();
const runsSeen: Array<{ role: string; title: string; isRecovery: boolean }> = [];
const reopenSeen = { devStartedOnPullRequest: false, devSawNote: false, reviewSawNote: false };
let sawLinkedEnv = false;
let idCounter = 0;

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

function act(role: string, title: string, text: string, worktree: string): string {
  const isRecovery = text.includes("A diagnosis found the root cause");
  runsSeen.push({ role, title, isRecovery });
  if (role === "review" && text.includes("A person reopened this task")) reopenSeen.reviewSawNote = text.includes(REOPEN_NOTE);
  if (role === "plan") {
    const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1] ?? "";
    const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1] ?? "";
    const repository = /the first is the current directory\):\n- ([^:\n]+):/.exec(text)?.[1] ?? "";
    if (planPath) writeFileSync(planPath, "# Plan\n\n## Decisions\n- None\n");
    if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [[repository]] }));
    return "done";
  }
  if (role === "diagnose") {
    const diagnosisPath = /Write your report to exactly (.+?\.md):/.exec(text)?.[1] ?? "";
    const evidence = /without the task's changes: (\S+)/.exec(text)?.[1] ?? "";
    const verdict = text.includes("left conflict markers in:") ? "conflict" : title.includes("environment") ? "environment" : title.includes("permission") ? "permission" : "code";
    const needed = verdict === "environment" ? "start the local database" : verdict === "permission" ? "allow the command `make migrate`" : "nothing";
    const summary = verdict === "environment" ? `Summary: ${ENVIRONMENT_SUMMARY}\n` : verdict === "permission" ? "" : "Summary: Code sai, agent sẽ tự sửa.\n";
    writeFileSync(diagnosisPath, `# Diagnosis\n\nRoot cause found in the evidence (${existsSync(evidence) ? "evidence present" : "no evidence"}).\n\n## Next approach\nDo it differently.\n\n${summary}Needed: ${needed}\nDiagnosis: ${verdict}\n`);
    return "done";
  }
  if (role === "review") {
    const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
    if (reviewPath) writeFileSync(reviewPath, `# Review\n\nSummary: ${REVIEW_SUMMARY}\nVerdict: clear\n`);
    return "done";
  }
  if (role !== "dev") return "done";
  if (text.includes("a person reopened it because")) {
    reopenSeen.devSawNote = text.includes(REOPEN_NOTE);
    reopenSeen.devStartedOnPullRequest = existsSync(join(worktree, "env-feature.txt"));
    writeFileSync(join(worktree, "reopen-fix.txt"), "fixed\n");
    return "Goal: met";
  }
  if (title === "Code bug") {
    if (isRecovery) {
      rmSync(join(worktree, "broken.flag"), { force: true });
      return "Goal: met";
    }
    writeFileSync(join(worktree, "feature.txt"), "feature\n");
    writeFileSync(join(worktree, "broken.flag"), "x\n");
    return "Goal: not met — the check exits 1";
  }
  if (title === "Needs permission") {
    writeFileSync(join(worktree, "migration.sql"), "select 1;" + "\n");
    return "Goal: not met — the migration command is not allowed";
  }
  if (title.startsWith("Needs environment")) {
    writeFileSync(join(worktree, "env-feature.txt"), "feature\n");
    return "Goal: not met — the database is unreachable";
  }
  const shared = join(worktree, "shared.txt");
  if (isRecovery && readFileSync(shared, "utf8").includes("<<<<<<<")) {
    writeFileSync(shared, "one\ntwo\n");
    return "done";
  }
  if (title === "Part one") writeFileSync(shared, "one\n");
  if (title === "Part two") writeFileSync(shared, "two\n");
  if (title === "Conflicting feature") writeFileSync(join(worktree, "feature-check.txt"), "ok\n");
  return "done";
}

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  const worktreeName = basename(input.cwd);
  modelsByRole.set(worktreeName.split("-")[0] ?? "", new Set([...(modelsByRole.get(worktreeName.split("-")[0] ?? "") ?? []), input.args.includes("--model") ? (input.args[input.args.indexOf("--model") + 1] ?? "") : "default"]));
  const worktree = input.cwd;
  if (input.prompt.startsWith("/goal")) goalPrompts.push(input.prompt);
  setTimeout(() => {
    mkdirSync(worktree, { recursive: true });
    const text = instructionsOf(input);
    const role = worktreeName.split("-")[0] ?? "";
    const title = /agent-fleet task "([^"]+)"/.exec(text)?.[1] ?? "";
    const resultText = act(role, title, text, worktree);
    input.onEvent({ kind: "session-started", sessionId: `s${worktreeName}`, cwd: worktree, model: "fake" });
    if (role === "dev" && title === "Code bug" && existsSync(join(worktree, ".env"))) {
      sawLinkedEnv = true;
      input.onEvent({ kind: "assistant-text", text: `The test printed the environment: ${readFileSync(join(worktree, ".env"), "utf8")}` });
    }
    if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: fake" });
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s${worktreeName}`, numTurns: 1, totalCostUsd: 0, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  }, 50);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

const orchestrator = await RunOrchestrator.create({
  store: {
    load: async () => ({
      workspaces: [], projects: [{ id: "p1", name: "calc", repoPath: REPO }], runs: [], tasks: [], agents, workflows, issueSources: [], teamFile: null,
      repositorySettings: [{ projectId: "p1", linkPaths: [".env"], reviewRounds: 1, landing: "pr", targetBranch: "dev", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false } }],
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
  maxConcurrentRuns: 8,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(),
  createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
  summarizePlainly: async (failure) => `Tóm tắt bằng model: ${failure.title}${failure.needsPerson ? " (cần người)" : ""}`,
});

const draft = { homeProjectId: "p1", mode: { kind: "auto" as const }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true, dependsOn: [] };
const goal = { condition: "the check passes", rounds: 2 };
const codeBug = await orchestrator.createTask({ ...draft, title: "Code bug", description: "x", risk: "low", goal });
const environment = await orchestrator.createTask({ ...draft, title: "Needs environment", description: "x", risk: "low", goal });
const permission = await orchestrator.createTask({ ...draft, title: "Needs permission", description: "x", risk: "low", goal });
const beforeReview = await orchestrator.createTask({ ...draft, title: "Needs environment before review", description: "x", risk: "medium", goal, mode: { kind: "workflow", workflowId: "dev-review" } });
const feature = await orchestrator.createTask({ ...draft, title: "Conflicting feature", description: "x", risk: "high", goal: null, integrationBranch: "feat/conflicting" });
const partOne = await orchestrator.createTask({ ...draft, title: "Part one", description: "x", risk: "low", goal: null, parentId: feature.id });
const partTwo = await orchestrator.createTask({ ...draft, title: "Part two", description: "x", risk: "low", goal: null, parentId: feature.id });
await orchestrator.startTasks([codeBug.id, environment.id, permission.id, beforeReview.id, feature.id, partOne.id, partTwo.id]);

const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
const names: Record<string, string> = { [codeBug.id]: "code", [environment.id]: "environment", [permission.id]: "permission", [beforeReview.id]: "before review", [feature.id]: "feature", [partOne.id]: "part one", [partTwo.id]: "part two" };
const lastSeen: Record<string, string> = {};
const deadline = Date.now() + DEADLINE_MS;
while (Date.now() < deadline) {
  orchestrator.pumpTasks();
  for (const id of Object.keys(names)) {
    const task = byId(id);
    const marker = `${task.stage} diag=${task.diagnosisCount} ${task.landings.map((landing) => `${landing.branch}:${landing.state}`).join(",")}`;
    if (lastSeen[id] !== marker) log(`${names[id]} -> ${marker}`);
    lastSeen[id] = marker;
  }
  const isSettled = (id: string) => ["done", "on-hold", "failed"].includes(byId(id).stage) && !byId(id).recovery;
  if ([codeBug.id, environment.id, permission.id, beforeReview.id, feature.id].every(isSettled) && byId(feature.id).landings.length > 0) break;
  await sleep(300);
}

const evidence = readFileSync(join(WORK, "tasks", codeBug.id, "check-evidence.md"), "utf8");
check("the evidence compares the worktree with the base commit", /task's worktree[\s\S]*failed \(exit 1\)[\s\S]*base commit[\s\S]*passed/.test(evidence));
check("the evidence runs check commands only, never tools", !evidence.includes("remove-file.mjs"));
check("a code failure is diagnosed, fixed with a new approach and lands", byId(codeBug.id).stage === "done" && byId(codeBug.id).diagnosisCount === 1 && runsSeen.some((run) => run.title === "Code bug" && run.isRecovery), `${byId(codeBug.id).stage} diag=${byId(codeBug.id).diagnosisCount}`);
const environmentTask = byId(environment.id);
check("an environment failure goes to Stopped for an automatic retry, with the diagnosis and no extra dev round", environmentTask.stage === "failed" && environmentTask.isRetryable && environmentTask.failureKind === "environment" && (environmentTask.failureReason ?? "").includes("Needed: start the local database") && runsSeen.filter((run) => run.title === "Needs environment" && run.role === "dev").length === 1, `${environmentTask.stage} devRuns=${runsSeen.filter((run) => run.title === "Needs environment" && run.role === "dev").length} retryable=${environmentTask.isRetryable} note=${JSON.stringify(environmentTask.failureReason?.slice(0, 120))}`);
const conflicted = [partOne.id, partTwo.id].map(byId).find((part) => part.diagnosisCount > 0);
check("a merge conflict into the feature branch is diagnosed and resolved", Boolean(conflicted) && [partOne.id, partTwo.id].every((id) => byId(id).stage === "done"), conflicted ? names[conflicted.id] : "no part needed a diagnosis");
const shared = git(REPO, "show", "origin/feat/conflicting:shared.txt");
check("the feature branch keeps both sides of the conflict", shared.includes("one") && shared.includes("two"), JSON.stringify(shared));
const permissionTask = byId(permission.id);
check("a missing permission names the command, and the running task waits and is tried again on its own instead of stopping for a person", permissionTask.stage === "failed" && permissionTask.isRetryable && permissionTask.stopKind === "permission" && permissionTask.failureKind === "permission" && (permissionTask.failureReason ?? "").includes("Needed: allow the command `make migrate`") && (permissionTask.failureReason ?? "").includes("Tried again on its own every 15 minutes"), JSON.stringify(permissionTask.failureReason?.slice(0, 200)));
check("no task was moved to On hold by the system", orchestrator.listTasks().every((task) => task.stage !== "on-hold" || task.isHeld === false), orchestrator.listTasks().filter((task) => task.stage === "on-hold").map((task) => task.title).join(", "));
check("the feature still ends in one pull request", byId(feature.id).stage === "done" && byId(feature.id).landings[0]?.state === "open");
const summaryDeadline = Date.now() + 10_000;
while (Date.now() < summaryDeadline && !byId(permission.id).failureSummary) {
  orchestrator.pumpTasks();
  await sleep(200);
}
check("a stop without a diagnosis summary gets one from the summarizing model", byId(permission.id).failureSummary === "Tóm tắt bằng model: Needs permission", JSON.stringify(byId(permission.id).failureSummary));
check("the reviewer's plain summary is kept on the task", byId(feature.id).reviewSummary === REVIEW_SUMMARY, JSON.stringify(byId(feature.id).reviewSummary));
check("a stopped task shows the diagnosis's plain summary", environmentTask.failureSummary === ENVIRONMENT_SUMMARY, JSON.stringify(environmentTask.failureSummary));

const environmentDevRuns = () => runsSeen.filter((run) => run.title === "Needs environment" && run.role === "dev").length;
const devRunsBeforePass = environmentDevRuns();
const runsBeforePass = runsSeen.length;
const passedTask = await orchestrator.passTask(environment.id);
check("Pass makes a stopped task Done with a pull request at once, without starting any agent", runsSeen.length === runsBeforePass && passedTask.stage === "done" && passedTask.landings[0]?.state === "open" && environmentDevRuns() === devRunsBeforePass && passedTask.failureSummary === null, `${passedTask.stage} landings=${passedTask.landings.map((landing) => landing.state).join(",")} devRuns=${devRunsBeforePass}->${environmentDevRuns()}`);
const skipped = await orchestrator.passTask(beforeReview.id);
check("Pass at Develop skips the Review step and goes straight to Done", skipped.stage === "done" && skipped.landings[0]?.state === "open" && !runsSeen.some((run) => run.title === "Needs environment before review" && run.role === "review"), `${skipped.stage} reviews=${runsSeen.filter((run) => run.title === "Needs environment before review" && run.role === "review").length}`);
const documents = await orchestrator.getTaskDocuments(environment.id);
check("the task's diagnosis, checks and pull request body can be read for review", Boolean(documents.diagnosis?.content.includes("Diagnosis: environment") && documents.checks?.content.includes("base commit") && documents.pullRequest?.content.includes("## Opened before every step finished")), Object.entries(documents).map(([key, value]) => `${key}:${value ? "yes" : "no"}`).join(" "));
const [archivedTask] = await orchestrator.archiveTasks([environment.id]);
const refusedArchive = await orchestrator.archiveTasks([permission.id]).then(() => "archived", (error: unknown) => (error instanceof Error ? error.message : String(error)));
const [restoredTask] = await orchestrator.unarchiveTasks([environment.id]);
check("a done task can be archived and restored, and a task that is not done cannot be archived", Boolean(archivedTask?.archivedAt) && restoredTask?.archivedAt === null && refusedArchive.includes("not done"), `archived=${archivedTask?.archivedAt} restored=${restoredTask?.archivedAt} refused=${refusedArchive}`);
const passedBody = readFileSync(join(WORK, "tasks", environment.id, "pr-body.md"), "utf8");
check("the pull request lists the step a person passed and why", passedBody.includes("## Opened before every step finished") && passedBody.includes(`Passed by a person at the Develop step, skipping the steps after it, after it stopped with: ${ENVIRONMENT_SUMMARY}`), passedBody.slice(0, 300));

check("diagnosis runs on Opus while developers keep their agent's model", [...(modelsByRole.get("diagnose") ?? [])].join(",") === "opus" && !(modelsByRole.get("dev") ?? new Set()).has("opus"), [...modelsByRole].map(([role, models]) => `${role}:${[...models].join("/")}`).join(" "));
const stoppedBeforeEdit = byId(permission.id);
const edited = await orchestrator.updateTask(permission.id, { title: stoppedBeforeEdit.title, description: stoppedBeforeEdit.description, goal: { condition: "the migration file is valid SQL", rounds: 2 }, mode: stoppedBeforeEdit.mode, risk: stoppedBeforeEdit.risk, priority: stoppedBeforeEdit.priority, dependsOn: stoppedBeforeEdit.dependsOn, targetBranch: stoppedBeforeEdit.targetBranch, integrationBranch: null, parentId: null });
check("a Stopped task's goal can be fixed and it keeps its finished steps", edited.stage === "failed" && edited.goal?.condition === "the migration file is valid SQL" && edited.devRunIds.length === stoppedBeforeEdit.devRunIds.length, `${edited.stage} goal=${edited.goal?.condition} devRuns=${edited.devRunIds.length}`);
check("every goal handed to a developer carries the common evidence rules", goalPrompts.length > 0 && goalPrompts.every((prompt) => prompt.includes("How to judge this goal, whoever wrote it") && prompt.includes("never alone makes the goal not met") && prompt.includes("a threshold they miss makes the goal not met")), `${goalPrompts.length} goal prompt(s)`);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const waitUntil = async (isReady: () => boolean, ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until && !isReady()) {
    orchestrator.pumpTasks();
    await sleep(300);
  }
};
const ledgerPath = join(WORK, "fake-prs.json");
const readLedger = (): Array<{ number: number; humanApproved?: boolean }> => JSON.parse(readFileSync(ledgerPath, "utf8"));
const refusedEmpty = await orchestrator.reopenTask(beforeReview.id, "   ").then(() => "reopened", messageOf);
const refusedStopped = await orchestrator.reopenTask(permission.id, REOPEN_NOTE).then(() => "reopened", messageOf);
const codeBugPullRequest = byId(codeBug.id).landings.find((landing) => landing.prUrl)?.prUrl ?? "";
writeFileSync(ledgerPath, JSON.stringify(readLedger().map((pr) => (codeBugPullRequest.endsWith(`/pr/${pr.number}`) ? { ...pr, humanApproved: true } : pr)), null, 2));
await waitUntil(() => byId(codeBug.id).landings.some((landing) => landing.state === "merged"), 15_000);
const refusedMerged = await orchestrator.reopenTask(codeBug.id, REOPEN_NOTE).then(() => "reopened", messageOf);
check("Reopen is refused without a note, for a task that is not done, and once its pull request is merged", refusedEmpty.includes("Say what is still not done") && refusedStopped.includes("is failed, not done") && refusedMerged.includes("already merged"), `${refusedEmpty} | ${refusedStopped} | ${refusedMerged}`);

const reopenedBefore = byId(beforeReview.id);
const pullRequestUrl = reopenedBefore.landings.find((landing) => landing.prUrl)?.prUrl ?? null;
const pullRequestBranch = reopenedBefore.landings.find((landing) => landing.prUrl)?.branch ?? "";
const pullRequestCount = readLedger().length;
const reviewsBeforeReopen = runsSeen.filter((run) => run.title === "Needs environment before review" && run.role === "review").length;
const reopened = await orchestrator.reopenTask(beforeReview.id, REOPEN_NOTE);
check("Reopen sends a done task back to its developer with the note", reopened.stage === "developing" && reopened.reopenNote === REOPEN_NOTE, `${reopened.stage} note=${JSON.stringify(reopened.reopenNote)}`);
await waitUntil(() => ["done", "failed"].includes(byId(beforeReview.id).stage), 60_000);
const afterReopen = byId(beforeReview.id);
git(REPO, "fetch", "-q", "origin");
const branchFiles = git(REPO, "ls-tree", "--name-only", `origin/${pullRequestBranch}`).split("\n");
check("the reopened work starts on the pull request's branch and the developer and reviewer both get the note", reopenSeen.devStartedOnPullRequest && reopenSeen.devSawNote && reopenSeen.reviewSawNote, JSON.stringify(reopenSeen));
check(
  "a reopened task is reviewed again and updates the same pull request instead of opening a new one",
  afterReopen.stage === "done" &&
    branchFiles.includes("reopen-fix.txt") &&
    afterReopen.landings.some((landing) => landing.prUrl === pullRequestUrl && landing.state === "open") &&
    readLedger().length === pullRequestCount &&
    runsSeen.filter((run) => run.title === "Needs environment before review" && run.role === "review").length === reviewsBeforeReopen + 1,
  `${afterReopen.stage} branch=${pullRequestBranch} files=${branchFiles.join(",")} landings=${afterReopen.landings.map((landing) => `${landing.prUrl ?? landing.branch}:${landing.state}`).join(",")} prs=${pullRequestCount}->${readLedger().length}`,
);
const loggedText = JSON.stringify([...events.values()]);
const codeBugBody = readFileSync(join(WORK, "tasks", codeBug.id, "pr-body.md"), "utf8");
const committedEnv = orchestrator.listTasks().flatMap((task) => task.landings).filter((landing) => landing.prUrl).some((landing) => git(REPO, "ls-tree", "--name-only", `origin/${landing.branch}`).split("\n").includes(".env"));
check(
  "a linked .env reaches the worktree, but its values never reach the run log, the pull request or git",
  sawLinkedEnv && !loggedText.includes(SECRET) && loggedText.includes("[redacted]") && !codeBugBody.includes(SECRET) && !committedEnv,
  `sawEnv=${sawLinkedEnv} inLog=${loggedText.includes(SECRET)} masked=${loggedText.includes("[redacted]")} inBody=${codeBugBody.includes(SECRET)} committed=${committedEnv}`,
);
const failed = results.filter((result) => !result.passed);
log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length > 0 ? 1 : 0);
