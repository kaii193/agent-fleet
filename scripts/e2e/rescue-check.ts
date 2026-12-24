import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import type { ClaudeRunExit, ClaudeRunHandle } from "../../packages/daemon/src/run-executor.ts";
import type { RescueContext, RescueDecision } from "../../packages/daemon/src/task-rescuer.ts";

const START = Date.parse("2026-12-01T08:00:00.000Z");
const NOW = START + 10 * 60_000;
const REPO_PATH = "C:/repos/demo";
const work = mkdtempSync(join(tmpdir(), "agent-fleet-rescue-check-"));
const tasksRoot = join(work, "tasks");
const results: Array<{ name: string; passed: boolean }> = [];
const check = (name: string, passed: boolean, detail: string) => {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${detail}`);
};

const devThenReview = [{ role: "dev" as const, agentId: "a", waitForApproval: false }, { role: "review" as const, agentId: "a", waitForApproval: false }];
function stoppedTask(id: string, title: string, patch: Partial<Task>): Task {
  const at = new Date(START).toISOString();
  return {
    id, homeProjectId: "p1", title, description: `${title}. Done when: coverage of the parser is at least 90%.`, stage: "failed", workflowName: "Quick", steps: devThenReview, stepIndex: 0,
    reviewVerdict: null, goal: { condition: "pnpm test exits 0 and coverage is at least 90%", rounds: 4 }, source: null, priority: "P2", risk: "low", dependsOn: [], parentId: null, integrationBranch: null,
    diagnosisCount: 0, diagnosisNote: null, failureSummary: null, reviewSummary: null, passedSteps: [], archivedAt: null, fixesPullRequest: null, isUnclear: false, failureKind: null, recovery: null,
    mode: { kind: "auto" }, checkRunId: null, readinessNote: null, reviewRound: 0, fixRunIds: [], commitTitle: null, landings: [], targetBranch: null, planRunIds: [], planPath: null, repoOrder: [["p1"]],
    devRunIds: [], reviewRunId: null, reviewPath: null, devStepIndex: 0, revisionNote: null, reopenNote: null, needsPerson: null, criteria: [], personTodos: [], isStoppedByPerson: false, decisions: [], acceptance: [], verification: null,
    failureReason: "The goal was not met: the developer cannot see an exit code", isRetryable: false, retryCount: 1, isChecked: true, isHeld: false, createdAt: at, updatedAt: at, ...patch,
  };
}

const seeded = [
  stoppedTask("unprovable", "Goal asks for an exit code", {}),
  stoppedTask("needs-key", "Needs an embedding key", { failureKind: "environment", failureReason: "No OPENAI_API_KEY in the worktree" }),
  stoppedTask("weakening", "Writer would drop the threshold", {}),
  stoppedTask("person-stopped", "Stopped by a person", { isStoppedByPerson: true }),
  stoppedTask("just-stopped", "Stopped a moment ago", { updatedAt: new Date(NOW - 5_000).toISOString() }),
  stoppedTask("used-up", "Rescued three times already", { devRunIds: ["used-up-run"] }),
  stoppedTask("used-up-empty", "Rescued three times with no work", {}),
  stoppedTask("conflict", "Criteria contradict each other", {
    failureKind: "spec",
    needsPerson: "Anh/chị cần chọn: (a) đặt dòng phụ ngay sau neo, hoặc (b) chấp nhận dòng phụ có thể mất.",
    goal: { condition: "Unit tests you write pass: the block stays at most 500 tokens and the aside line is lowest priority", rounds: 4 },
  }),
  stoppedTask("new-number", "Choice needs a new limit", { failureKind: "spec", goal: { condition: "Unit tests you write pass: the block stays at most 500 tokens", rounds: 4 } }),
  stoppedTask("long-rewrite", "Rewrite would be too long", {}),
  stoppedTask("adds-requirements", "Rewrite adds requirements", {}),
  stoppedTask("asks-git", "Rewrite asks for git", {}),
  stoppedTask("forgets", "Forgets to shorten the first time", { failureKind: "spec", goal: { condition: `Unit tests you write pass: the block stays at most 500 tokens and the aside line is lowest priority. ${"Keep every line of the block as it is. ".repeat(85)}`, rounds: 4 } }),
  stoppedTask("long-conflict", "Long goal that contradicts itself", { failureKind: "spec", goal: { condition: `Unit tests you write pass: the block stays at most 500 tokens and the aside line is lowest priority. ${"Keep every line of the block as it is. ".repeat(85)}`, rounds: 4 } }),
  stoppedTask("broken-command", "Acceptance command uses an unknown flag", { acceptance: ["pnpm nx test go-find-web --testPathPatterns=answer-widgets"], failureReason: "The same checks failed 3 rounds in a row: CACError: Unknown option `--testPathPatterns`" }),
  stoppedTask("too-long", "Goal too long for goal", { isStoppedByPerson: true, goal: { condition: `Unit tests you write pass. ${"Keep every line of the block as it is. ".repeat(95)}`, rounds: 4 } }),
];
mkdirSync(work, { recursive: true });
const conflictStoppedAt = seeded.find((task) => task.id === "conflict")?.updatedAt ?? null;
writeFileSync(join(work, "task-rescues.json"), JSON.stringify({ rescues: { "used-up": { count: 3, handledStopAt: null }, "used-up-empty": { count: 3, handledStopAt: null }, conflict: { count: 1, handledStopAt: conflictStoppedAt } }, activity: [] }));
const seededRuns = [{
  id: "used-up-run", projectId: "p1", prompt: "x", worktreeName: "dev-used-up-run", status: "succeeded" as const, createdAt: new Date(START).toISOString(), startedAt: null, finishedAt: null, sessionId: null, worktreePath: null,
  baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: null, lastActivity: null, mergedInto: null, mergeState: null, mergeNote: null, resolvesRunId: null,
  taskId: "used-up", role: "dev" as const, agentId: null, extraDirs: [], instructions: null, goalRounds: null, goalOutcome: null, goalFeedbackCount: 0, goalFeedback: null,
}];
for (const task of seeded) mkdirSync(join(tasksRoot, task.id), { recursive: true });

const asked: string[] = [];
const decisions: Record<string, RescueDecision> = {
  "Goal asks for an exit code": { verdict: "rewrite-proof", reason: "Goal đòi exit code mà agent không thấy được.", goal: "Unit tests you write pass and coverage is at least 90%; quote the summary lines", decision: null },
  "Needs an embedding key": { verdict: "person-part", reason: "Repo không có OPENAI_API_KEY trong .env.", goal: null, decision: "Đặt OPENAI_API_KEY vào .env của repo rồi chạy lại phần gọi embedding thật." },
  "Writer would drop the threshold": { verdict: "rewrite-proof", reason: "Đổi cách chứng minh.", goal: "Unit tests you write pass; quote the summary line", decision: null },
  "Criteria contradict each other": { verdict: "decide", reason: "Chọn (a): giữ đủ tiêu chí và giới hạn 500.", goal: null, decision: "Put the aside line right after the anchor and cut the next steps first; this overrides 'the aside line is lowest priority'." },
  "Choice needs a new limit": { verdict: "decide", reason: "Nâng giới hạn.", goal: null, decision: "Raise the block limit to at most 700 tokens." },
  "Long goal that contradicts itself": { verdict: "decide", reason: "Chọn (a) và rút gọn goal.", goal: "Unit tests you write pass: the block stays at most 500 tokens, the anchor is never cut, the aside line follows the anchor", decision: "Put the aside line right after the anchor; next steps are cut first." },
  "Rewrite adds requirements": { verdict: "rewrite-proof", reason: "Thêm việc.", goal: `Unit tests you write pass and coverage is at least 90%. ${"Also refactor the parser and add a cache. ".repeat(9)}`, decision: null },
  "Rewrite asks for git": { verdict: "rewrite-proof", reason: "Dùng git.", goal: "Unit tests you write pass and coverage is at least 90%; `git diff` shows only src/", decision: null },
  "Acceptance command uses an unknown flag": { verdict: "fix-command", reason: "vitest 4 không hiểu --testPathPatterns.", goal: null, decision: null, acceptance: ["pnpm nx test go-find-web --run answer-widgets"] },
  "Rewrite would be too long": { verdict: "rewrite-proof", reason: "Viết lại.", goal: `Unit tests you write pass and coverage is at least 90%. ${"Quote the summary line. ".repeat(160)}`, decision: null },
};
const runPrompts: string[] = [];
const feedbacks: string[] = [];
const developerLogs: Array<string | null> = [];
const rescueContexts: RescueContext[] = [];
async function rescueTask(context: RescueContext): Promise<RescueDecision> {
  asked.push(context.title);
  rescueContexts.push(context);
  developerLogs.push(context.developerLog);
  if (context.title === "Forgets to shorten the first time") {
    feedbacks.push(context.feedback ?? "");
    return context.feedback
      ? { verdict: "decide", reason: "Chọn (a), lần này có rút gọn goal.", goal: "Unit tests you write pass: the block stays at most 500 tokens, the aside line follows the anchor", decision: "Put the aside line right after the anchor." }
      : { verdict: "decide", reason: "Chọn (a).", goal: null, decision: "Put the aside line right after the anchor." };
  }
  return decisions[context.title] ?? { verdict: "leave", reason: "Không có gì để làm.", goal: null, decision: null };
}

const deps: OrchestratorDependencies = {
  store: {
    load: async () => ({ workspaces: [], projects: [{ id: "p1", name: "demo", repoPath: REPO_PATH }], runs: seededRuns, tasks: seeded, agents: [{ id: "a", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: ["p1"], commandAllowlist: ["*"] }], workflows: [], issueSources: [], teamFile: null, repositorySettings: [] }),
    save: async () => undefined,
  },
  runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
  git: { resolveRepoRoot: async () => REPO_PATH, readHeadCommit: async () => "abc123" },
  startRun: (input): ClaudeRunHandle => {
    runPrompts.push(input.prompt);
    let finish: (exit: ClaudeRunExit) => void = () => undefined;
    const finished = new Promise<ClaudeRunExit>((done) => {
      finish = done;
    });
    return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "" }) };
  },
  computeWorktreeDiff: async () => "",
  deleteWorktree: async (location) => ({ outcome: "deleted", branch: `worktree-${location.worktreeName}` }),
  gather: {
    mergeRun: async () => ({ outcome: "nothing-to-merge", integrationBranch: "fleet/x" }),
    prepareResolution: async () => ({ worktreePath: "C:/wt/resolve", baseCommit: "abc", conflictedFiles: [] }),
    completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/x", commit: "def" }),
  },
  autoGather: false,
  issueReader: { listLabeledIssues: async () => [] },
  issuePollMinutes: 0,
  prepareWorktree: async () => [],
  schedulerIntervalMs: 0,
  storage: {
    sizes: async () => ({ dataDir: work, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
    removeRunFiles: async () => undefined,
    removeTaskFiles: async () => undefined,
    clearSweepReports: async () => 0,
    clearDaemonLog: async () => undefined,
  },
  sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(work, "sweeps") },
  landingGit: {
    fetchTarget: async () => "origin/main",
    commitAll: async () => false,
    pushBranch: async () => undefined,
    createPullRequest: async () => "https://fake.invalid/pr/1",
    createIssue: async () => 101,
    enableAutoMerge: async () => undefined,
    pullRequestState: async () => "OPEN",
    ensureRemoteBranch: async () => undefined,
    mergeIntoBranch: async () => undefined,
    pullRequestDetails: async () => ({ createdAt: new Date(START).toISOString(), checks: "passing" }),
  },
  contextFiles: {
    isDirectory: async () => true,
    readWorkspaceContext: async () => null,
    writeWorkspaceContext: async () => undefined,
    assertWorkspaceContextReady: async () => undefined,
    prepareRunContext: async () => null,
  },
  skills: { listSkills: async () => [] },
  tasksRoot,
  agent: { executable: "claude", allowedTools: ["Read"], maxTurns: 5, maxBudgetUsd: 1, model: "sonnet" },
  maxConcurrentRuns: 20,
  notify: () => undefined,
  reportError: (message, error) => console.error("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(NOW),
  createId: (() => {
    let counter = 0;
    return () => `id${String(++counter).padStart(3, "0")}`;
  })(),
  rescueTask,
};

const orchestrator = await RunOrchestrator.create(deps);
await orchestrator.runWorkerNow("task-rescuer");
const task = (id: string) => orchestrator.listTasks().find((candidate) => candidate.id === id);
const activity = orchestrator.listWorkerActivity("task-rescuer");

const unprovable = task("unprovable");
check("an unprovable goal is rewritten, keeping its threshold, and the task resumes", unprovable?.goal?.condition.startsWith("Unit tests you write pass and coverage is at least 90%") === true && unprovable.stage !== "failed" && unprovable.description.includes("at least 90%"), `stage=${unprovable?.stage} goal=${unprovable?.goal?.condition}`);
const needsKey = task("needs-key");
check(
  "work only a person can do is listed for the person merging, recorded as a decision so the goal stops asking for it, and the task resumes instead of waiting",
  needsKey?.stage !== "failed" && needsKey?.needsPerson === null && needsKey.personTodos.includes("Đặt OPENAI_API_KEY vào .env của repo rồi chạy lại phần gọi embedding thật.") && needsKey.decisions.some((decision) => decision.by === "rescue-worker" && decision.note.startsWith("Leave this to the person merging")),
  `stage=${needsKey?.stage} needsPerson=${needsKey?.needsPerson} todos=${JSON.stringify(needsKey?.personTodos)}`,
);
const weakening = task("weakening");
check("a rewrite that drops a threshold is refused, the goal is kept and the task is resumed as it is", weakening?.goal?.condition === "pnpm test exits 0 and coverage is at least 90%" && weakening.stage !== "failed" && weakening.needsPerson === null, `goal=${weakening?.goal?.condition} stage=${weakening?.stage}`);
check("tasks a person stopped, and tasks that stopped a moment ago, are left alone", !asked.includes("Stopped by a person") && !asked.includes("Stopped a moment ago") && task("person-stopped")?.needsPerson === null, `asked=${asked.join(" | ")}`);
const usedUp = task("used-up");
check(
  "a task rescued three times already is not handed to a person: the work done so far goes out with what is left listed for the person merging",
  !asked.includes("Rescued three times already") && usedUp?.stage !== "failed" && usedUp?.needsPerson === null && (usedUp?.passedSteps ?? []).some((line) => line.startsWith("Task Rescue Worker opened it unfinished")) && (usedUp?.personTodos ?? []).some((line) => line.startsWith("[before-merge] Task chưa xong hẳn")),
  `stage=${usedUp?.stage} passed=${JSON.stringify(usedUp?.passedSteps)} todos=${JSON.stringify(usedUp?.personTodos)}`,
);
const usedUpEmpty = task("used-up-empty");
check("one with no work to open stays stopped, still without waiting for a person", usedUpEmpty?.stage === "failed" && usedUpEmpty.needsPerson === null, `stage=${usedUpEmpty?.stage} needsPerson=${usedUpEmpty?.needsPerson}`);
const conflict = task("conflict");
check(
  "a task handed to a person under the old rules is looked at again, and a contradiction is decided, logged and resumed",
  asked.includes("Criteria contradict each other") && conflict?.stage !== "failed" && conflict?.needsPerson === null && conflict.decisions[0]?.by === "rescue-worker" && conflict.decisions[0].reason === "Chọn (a): giữ đủ tiêu chí và giới hạn 500.",
  `stage=${conflict?.stage} needsPerson=${conflict?.needsPerson} decisions=${JSON.stringify(conflict?.decisions)}`,
);
check("the decision reaches the developer's goal", runPrompts.some((prompt) => prompt.startsWith("/goal ") && prompt.includes("Put the aside line right after the anchor")), `${runPrompts.length} run(s) started`);
const longConflict = task("long-conflict");
check("a decision can shorten a goal that no longer fits, keeping its numbers", longConflict?.stage !== "failed" && longConflict?.goal?.condition.startsWith("Unit tests you write pass: the block stays at most 500 tokens, the anchor") === true && longConflict.decisions.length === 1, `stage=${longConflict?.stage} goal=${longConflict?.goal?.condition.slice(0, 80)}`);
const forgets = task("forgets");
check("a refused answer is sent back to the writer once with the reason, and the fixed answer is taken", feedbacks.length === 2 && feedbacks[0] === "" && feedbacks[1]?.includes("4000") === true && forgets?.stage !== "failed" && forgets?.decisions.length === 1, `asked ${feedbacks.length} time(s), stage=${forgets?.stage}`);
const newNumber = task("new-number");
check("a decision that brings a new number is refused: no decision is recorded and the task is resumed as it is", newNumber?.stage !== "failed" && newNumber?.decisions.length === 0 && newNumber.needsPerson === null, `stage=${newNumber?.stage} decisions=${newNumber?.decisions.length}`);
const longRewrite = task("long-rewrite");
check("a rewritten goal too long for /goal is refused and the goal kept", longRewrite?.goal?.condition === "pnpm test exits 0 and coverage is at least 90%" && longRewrite.needsPerson === null, `goal=${longRewrite?.goal?.condition}`);
const addsRequirements = task("adds-requirements");
const asksGit = task("asks-git");
const refusedDetail = (prefix: string) => activity.find((entry) => entry.kind === "task-retried" && entry.pullRequest?.startsWith(prefix))?.detail ?? "";
check(
  "a rewrite that grows the goal by more than 300 characters, or asks for git, is refused, logged with why, and the goal kept",
  addsRequirements?.goal?.condition === "pnpm test exits 0 and coverage is at least 90%" && asksGit?.goal?.condition === "pnpm test exits 0 and coverage is at least 90%" && refusedDetail("adds-req").includes("thêm yêu cầu") && refusedDetail("asks-git").includes("git command") && refusedDetail("asks-git").includes("refused"),
  `${refusedDetail("adds-req").slice(0, 100)} | ${refusedDetail("asks-git").slice(0, 100)}`,
);
const brokenCommand = task("broken-command");
check(
  "an acceptance command that can never pass (an unknown flag) is replaced by the rescuer with one that checks the same thing, and the task resumes",
  JSON.stringify(brokenCommand?.acceptance) === JSON.stringify(["pnpm nx test go-find-web --run answer-widgets"]) && brokenCommand?.stage !== "failed" && brokenCommand?.verification === null && rescueContexts.some((context) => context.title === "Acceptance command uses an unknown flag" && context.acceptance.includes("pnpm nx test go-find-web --testPathPatterns=answer-widgets")),
  `stage=${brokenCommand?.stage} acceptance=${JSON.stringify(brokenCommand?.acceptance)}`,
);
const kinds = activity.map((entry) => `${entry.kind}:${entry.pullRequest?.slice(0, 8) ?? "-"}`);
check(
  "the activity log records each decision",
  kinds.includes("task-rescued:unprovab") && kinds.includes("task-decided:conflict") && kinds.includes("task-decided:needs-ke") && ["weakenin", "new-numb", "long-rew"].every((prefix) => kinds.includes(`task-retried:${prefix}`)) && kinds.includes("needs-person:used-up "),
  kinds.join(", "),
);

const askedBefore = asked.length;
await orchestrator.runWorkerNow("task-rescuer");
check("a stop is handled once: the next check asks nothing about the same stops", asked.length === askedBefore, `asked ${askedBefore} then ${asked.length}`);
await orchestrator.startTasks(["too-long"]);
for (let waited = 0; waited < 3_000 && task("too-long")?.stage === "backlog"; waited += 50) await new Promise((resume) => setTimeout(resume, 50));
const tooLong = task("too-long");
check("a goal longer than /goal accepts stops at once with what to shorten, instead of a run that never starts", tooLong?.stage === "failed" && (tooLong.failureReason ?? "").includes("too long for /goal"), `stage=${tooLong?.stage} reason=${tooLong?.failureReason?.slice(0, 120)}`);
let refusal = "";
try {
  await orchestrator.createTask({ homeProjectId: "p1", title: "Huge goal", description: "x", goal: { condition: "y".repeat(3500), rounds: 4 }, mode: { kind: "goal-only" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null, hold: true });
} catch (error) {
  refusal = error instanceof Error ? error.message : String(error);
}
check("a new task whose goal will not fit /goal is refused with the limit", refusal.startsWith("Goals are limited to"), refusal);
const running = orchestrator.runWorkerNow("task-rescuer");
const isRunningDuring = orchestrator.listWorkers().find((candidate) => candidate.id === "task-rescuer")?.isRunning;
const askedBeforeSecondClick = asked.length;
await orchestrator.runWorkerNow("task-rescuer");
await running;
const isRunningAfter = orchestrator.listWorkers().find((candidate) => candidate.id === "task-rescuer")?.isRunning;
check("a running worker says so, a second Run now does not start another check, and it clears when done", isRunningDuring === true && isRunningAfter === false && asked.length === askedBeforeSecondClick, `during=${isRunningDuring} after=${isRunningAfter}`);
const worker = orchestrator.listWorkers().find((candidate) => candidate.id === "task-rescuer");
check("the Task Rescue Worker is listed, on and acting by default", worker?.name === "Task Rescue Worker" && worker.kind === "tasks" && worker.isEnabled && worker.mode === "merge", JSON.stringify({ name: worker?.name, kind: worker?.kind, isEnabled: worker?.isEnabled, mode: worker?.mode }));

check("the rescuer is given the developer's run log with every stopped task", developerLogs.length > 0 && developerLogs.every((entry) => typeof entry === "string" && entry.length > 0), `${developerLogs.length} context(s): ${developerLogs[0]}`);

const failed = results.filter((result) => !result.passed);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length > 0 ? 1 : 0);
