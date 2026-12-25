import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProfile, Task, Workflow } from "@agent-fleet/shared";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import type { ClaudeRunExit, ClaudeRunHandle } from "../../packages/daemon/src/run-executor.ts";
import type { PullRequestDetails } from "../../packages/daemon/src/task-landing.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";

const MS_PER_MINUTE = 60_000;
const WAITING_TITLE = "Waits on a long eval";
const MS_PER_HOUR = 3_600_000;
const START = Date.parse("2026-12-01T08:00:00.000Z");
const REPO_PATH = "C:/repos/demo";
const work = mkdtempSync(join(tmpdir(), "agent-fleet-sweep-check-"));
const reportsDir = join(work, "sweeps");
let nowMs = START;
let idCounter = 0;
const log = (...parts: unknown[]) => console.log(`[clock ${new Date(nowMs).toISOString().slice(11, 16)}]`, ...parts);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const pullRequests: Record<string, PullRequestDetails> = {
  "https://fake.invalid/pr/1": { createdAt: new Date(START - 30 * MS_PER_HOUR).toISOString(), checks: "passing" },
  "https://fake.invalid/pr/2": { createdAt: new Date(START - MS_PER_HOUR).toISOString(), checks: "failing" },
  "https://fake.invalid/pr/3": { createdAt: new Date(START - MS_PER_HOUR).toISOString(), checks: "pending" },
};

function seedTask(id: string, title: string, patch: Partial<Task>): Task {
  const at = new Date(START).toISOString();
  return {
    id, homeProjectId: "p1", title, description: title, stage: "backlog", workflowName: "", steps: [], stepIndex: 0, reviewVerdict: null, goal: null, source: null,
    priority: "P2", risk: null, dependsOn: [], mode: { kind: "auto" }, checkRunId: null, readinessNote: null, reviewRound: 0, fixRunIds: [], commitTitle: null,
    landings: [], targetBranch: null, planRunIds: [], planPath: null, repoOrder: [], devRunIds: [], reviewRunId: null, reviewPath: null, devStepIndex: 0,
    revisionNote: null, criteria: [], personTodos: [], failureReason: null, isRetryable: false, retryCount: 0, isChecked: false, createdAt: at, updatedAt: at, ...patch,
  };
}

function openLanding(prUrl: string): Task["landings"][number] {
  return { projectId: "p1", branch: "feat/x", prUrl, autoMerge: false, state: "open", note: "Waiting for a person to merge" };
}

const seededTasks = [
  seedTask("waiting", "Needs input for 3 hours", { stage: "needs-input", readinessNote: "Which endpoint?", updatedAt: new Date(START - 3 * MS_PER_HOUR).toISOString() }),
  seedTask("fresh-waiting", "Needs input for 10 minutes", { stage: "needs-input", updatedAt: new Date(START - 10 * MS_PER_MINUTE).toISOString() }),
  seedTask("old-pr", "PR open 30 hours", { stage: "done", landings: [openLanding("https://fake.invalid/pr/1")] }),
  seedTask("red-pr", "PR with failing CI", { stage: "done", landings: [openLanding("https://fake.invalid/pr/2")] }),
  seedTask("ok-pr", "PR young and pending", { stage: "done", landings: [openLanding("https://fake.invalid/pr/3")] }),
  seedTask("fix-merged", "Resolve conflicts of PR #7 with main", { stage: "failed", steps: [{ role: "dev", agentId: "a", waitForApproval: false }], isRetryable: false, failureReason: "The dev run was stopped", fixesPullRequest: { url: "https://fake.invalid/pr/7", branch: "feat/seven", mergeBase: "main" } }),
  seedTask("fix-open", "Fix CI of PR #8", { stage: "on-hold", isHeld: true, fixesPullRequest: { url: "https://fake.invalid/pr/8", branch: "feat/eight", mergeBase: null } }),
];

// A team of its own, without a supervisor: the check is about running tasks, not about their intake.
const agent = (id: string, role: AgentProfile["role"]): AgentProfile => ({ id, name: id, role, model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] });
const agents = [agent("planner", "plan"), agent("developer", "dev")];
const workflows: Workflow[] = [{ id: "standard", name: "Standard", steps: [{ role: "plan", agentId: "planner", waitForApproval: false }, { role: "dev", agentId: "developer", waitForApproval: false }] }];

const stopsByRun: string[] = [];
const deps: OrchestratorDependencies = {
  store: {
    load: async () => ({ workspaces: [], projects: [{ id: "p1", name: "demo", repoPath: REPO_PATH }], runs: [], tasks: seededTasks, agents, workflows, issueSources: [], teamFile: null, repositorySettings: [{ projectId: "p1", linkPaths: [], setupCommands: [], gates: [], reviewRounds: 20, landing: "local" as const, targetBranch: null, allowedTargetBranches: [], mergeMethod: "squash" as const, antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false } }] }),
    save: async () => undefined,
  },
  runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
  git: { resolveRepoRoot: async () => REPO_PATH, readHeadCommit: async () => "abc123" },
  startRun: (input): ClaudeRunHandle => {
    if (input.prompt.includes(WAITING_TITLE)) {
      setTimeout(() => input.onEvent({ kind: "tool-call", toolUseId: "wake-1", toolName: "ScheduleWakeup", inputSummary: '{"delaySeconds":1500,"reason":"the eval takes about 25 minutes"}' }), 0);
    }
    let resolveFinished: (exit: ClaudeRunExit) => void = () => undefined;
    const finished = new Promise<ClaudeRunExit>((resolve) => {
      resolveFinished = resolve;
    });
    return {
      pid: 1000 + idCounter,
      finished,
      async stop() {
        stopsByRun.push(input.cwd);
        resolveFinished({ outcome: "exited", exitCode: 1, stderrTail: "" });
      },
    };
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
    sizes: async () => ({ dataDir: "C:/data", runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
    removeRunFiles: async () => undefined,
    removeTaskFiles: async () => undefined,
    clearSweepReports: async () => 0,
    clearDaemonLog: async () => undefined,
  },
  sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir },
  // The check moves the clock itself; with a beating guard such a jump would read as machine sleep.
  guardIntervalMs: 0,
  landingGit: {
    fetchTarget: async () => "origin/main",
    commitAll: async () => false,
    pushBranch: async () => undefined,
    createPullRequest: async () => "https://fake.invalid/pr/9",
    createIssue: async () => 101,
    enableAutoMerge: async () => undefined,
    pullRequestState: async (_repoPath, prUrl) => (prUrl.endsWith("/pr/7") ? "MERGED" : "OPEN"),
    ensureRemoteBranch: async () => undefined,
    mergeIntoBranch: async () => undefined,
    mergeForResolution: async () => [],
      mergeOntoNewBase: async () => ({ conflicted: [], previous: null }),
      abortMerge: async () => undefined,
      setPullRequestBase: async () => undefined,
      mergeCommitOf: async () => null,
    pullRequestDetails: async (_repoPath, prUrl) => {
      const details = pullRequests[prUrl];
      if (!details) throw new Error(`unknown PR ${prUrl}`);
      return details;
    },
  },
  contextFiles: {
    isDirectory: async () => true,
    readWorkspaceContext: async () => null,
    writeWorkspaceContext: async () => undefined,
    assertWorkspaceContextReady: async () => undefined,
    prepareRunContext: async () => null,
  },
  skills: { listSkills: async () => [] },
  tasksRoot: join(work, "tasks"),
  agent: { executable: "claude", allowedTools: ["Read"], maxTurns: 5, maxBudgetUsd: 1, model: "sonnet" },
  maxConcurrentRuns: 3,
  notify: () => undefined,
  reportError: (message, error) => console.error("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(nowMs),
  createId: () => `id${String(++idCounter).padStart(3, "0")}`,
};

const orchestrator = await RunOrchestrator.create(deps);
const base = { homeProjectId: "p1", goal: null, mode: { kind: "auto" as const }, risk: "low" as const, targetBranch: null };
const hung = await orchestrator.createTask({ ...base, title: "Hangs every time", description: "x", priority: "P0", dependsOn: [] });
const dependent = await orchestrator.createTask({ ...base, title: "Needs the hung task", description: "x", priority: "P1", dependsOn: [hung.id] });
const stoppedByPerson = await orchestrator.createTask({ ...base, title: "Stopped by a person", description: "x", priority: "P0", dependsOn: [] });
const waiting = await orchestrator.createTask({ ...base, title: WAITING_TITLE, description: "x", priority: "P0", dependsOn: [] });
orchestrator.pumpTasks();
await settle();

const taskById = (id: string) => orchestrator.listTasks().find((task) => task.id === id);
const activeRunOf = (id: string) => orchestrator.listRuns().find((run) => run.taskId === id && run.status === "running");
const describe = (id: string) => {
  const task = taskById(id);
  return `${task?.stage} retryCount=${task?.retryCount} retryable=${task?.isRetryable}${task?.failureReason ? ` · ${task.failureReason}` : ""}`;
};
const sweep = async (label: string) => {
  const report = await orchestrator.runSweep();
  await settle();
  log(`${label}:`);
  log(`  stopped=${JSON.stringify(report.stoppedRuns.map((run) => `${run.title} idle ${run.idleMinutes}m`))}`);
  log(`  retried=${JSON.stringify(report.retriedTasks.map((task) => task.title))}`);
  log(`  blocked=${JSON.stringify(report.blockedTasks.map((task) => `${task.title}: ${task.note}`))}`);
  log(`  waiting=${JSON.stringify(report.waitingTasks.map((task) => `${task.title}: ${task.note}`))}`);
  log(`  PRs=${JSON.stringify(report.stalePullRequests.map((pr) => `${pr.title} ${pr.checks} ${pr.ageHours.toFixed(1)}h`))}`);
  log(`  errors=${JSON.stringify(report.errors)} file=${report.reportPath ? "written" : "none"}`);
  log(`  hung: ${describe(hung.id)} | dependent: ${describe(dependent.id)} | stopped-by-person: ${describe(stoppedByPerson.id)}`);
  return report;
};

log(`running: hung=${Boolean(activeRunOf(hung.id))} stopped-by-person=${Boolean(activeRunOf(stoppedByPerson.id))}`);
const personRun = activeRunOf(stoppedByPerson.id);
if (personRun) await orchestrator.stopRun(personRun.id);
await settle();

nowMs += 5 * MS_PER_MINUTE;
await sweep("sweep 1 (+5 min, nothing idle long enough)");
nowMs += 20 * MS_PER_MINUTE;
const secondSweep = await sweep("sweep 2 (+25 min, hung run idle 25 min)");
const waitingKeptAt25 = !secondSweep.stoppedRuns.some((run) => run.taskId === waiting.id) && secondSweep.stoppedRuns.some((run) => run.taskId === hung.id);
await sweep("sweep 3 (same minute: too soon to retry)");
nowMs += 15 * MS_PER_MINUTE;
const fourthSweep = await sweep("sweep 4 (+15 min: retry the hung task)");
const waitingStoppedAt40 = fourthSweep.stoppedRuns.some((run) => run.taskId === waiting.id);
const stoppedSummary = taskById(stoppedByPerson.id)?.failureSummary ?? "";
const isStopSummaryPlain = stoppedSummary.startsWith("Bạn đã dừng task này; không có lỗi nào.");
log(`${isStopSummaryPlain ? "PASS" : "FAIL"} a task a person stopped says so plainly, with what Resume, Pass and Delete do, instead of a model's summary that reads like an error — ${stoppedSummary.slice(0, 90)}`);
const fixMerged = taskById("fix-merged");
const fixOpen = taskById("fix-open");
const isObsoleteClosed = fixMerged?.stage === "not-needed" && (fixMerged.failureSummary ?? "").includes("đã merge") && fixOpen?.stage === "on-hold";
log(`${isObsoleteClosed ? "PASS" : "FAIL"} a task fixing a pull request that is already merged is closed by the sweep with that reason, while one whose pull request is still open is left alone — merged=${fixMerged?.stage} (${fixMerged?.failureSummary}) open=${fixOpen?.stage}`);
log(`${waitingKeptAt25 && waitingStoppedAt40 ? "PASS" : "FAIL"} a run that scheduled a wake-up in 25 minutes is not stopped at 25 minutes idle, and is stopped once the wake-up time and its grace have passed — kept at 25=${waitingKeptAt25} stopped at 40=${waitingStoppedAt40}`);
log(`after retry: hung run active again=${Boolean(activeRunOf(hung.id))}`);
nowMs += 25 * MS_PER_MINUTE;
await sweep("sweep 5 (+25 min, hung again)");

const files = readdirSync(reportsDir);
log(`report files: ${files.length}`);
console.log(readFileSync(join(reportsDir, files.sort()[1] ?? ""), "utf8"));
process.exit(waitingKeptAt25 && waitingStoppedAt40 && isObsoleteClosed && isStopSummaryPlain ? 0 : 1);
