import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import type { ClaudeRunExit, ClaudeRunHandle } from "../../packages/daemon/src/run-executor.ts";
import type { PullRequestDetails } from "../../packages/daemon/src/task-landing.ts";

const MS_PER_HOUR = 3_600_000;
const START = Date.parse("2026-12-01T08:00:00.000Z");
const REPO_PATH = "C:/repos/demo";
const work = mkdtempSync(join(tmpdir(), "agent-fleet-restart-resume-check-"));
const reportsDir = join(work, "sweeps");
let nowMs = START;
let idCounter = 0;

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
    revisionNote: null, decisions: [], criteria: [], personTodos: [], acceptance: [], verification: null, failureReason: null, isRetryable: false, retryCount: 0, isChecked: false, isHeld: false, parentId: null, integrationBranch: null, createdAt: at, updatedAt: at, ...patch,
  };
}

const seededTasks = [
  seedTask("interrupted-dev", "Reviewing when the daemon stopped", { stage: "reviewing", steps: [{ role: "plan", agentId: "a", waitForApproval: false }, { role: "dev", agentId: "a", waitForApproval: false }, { role: "review", agentId: "a", waitForApproval: false }], stepIndex: 2, retryCount: 1, reviewRunId: "r1", isChecked: true }),
  seedTask("interrupted-held", "Held while developing", { stage: "developing", steps: [{ role: "plan", agentId: "a", waitForApproval: false }, { role: "dev", agentId: "a", waitForApproval: false }, { role: "review", agentId: "a", waitForApproval: false }], stepIndex: 1, retryCount: 1, devRunIds: ["r2"], isChecked: true, isHeld: true }),
];
const devThenReview = [{ role: "dev" as const, agentId: "a", waitForApproval: false }, { role: "review" as const, agentId: "a", waitForApproval: false }];
const recoveryFields = { diagnosisCount: 0, diagnosisNote: null, recovery: null, failureKind: null, failureSummary: null, reviewSummary: null, passedSteps: [], archivedAt: null, isUnclear: false };
seededTasks.push(
  seedTask("interrupted-diagnosis", "Diagnosing a goal that was not met when the daemon stopped", { ...recoveryFields, stage: "developing", steps: devThenReview, stepIndex: 1, reviewRound: 1, devRunIds: ["r3"], fixRunIds: ["r3"], diagnosisCount: 1, recovery: { kind: "goal", reason: "The goal was not met after 11 check round(s)", runId: "r4" }, isChecked: true }),
  seedTask("interrupted-fix", "Fixing review findings when the daemon stopped", { ...recoveryFields, stage: "developing", steps: devThenReview, stepIndex: 1, reviewRound: 1, devRunIds: ["r5"], fixRunIds: ["r5"], isChecked: true }),
);
const seededRunSpecs = [
  { id: "r1", taskId: "interrupted-dev", role: "review" as const, status: "interrupted" as const, goalOutcome: null },
  { id: "r2", taskId: "interrupted-held", role: "dev" as const, status: "interrupted" as const, goalOutcome: null },
  { id: "r3", taskId: "interrupted-diagnosis", role: "dev" as const, status: "succeeded" as const, goalOutcome: "not-met" as const },
  { id: "r4", taskId: "interrupted-diagnosis", role: "diagnose" as const, status: "running" as const, goalOutcome: null },
  { id: "r5", taskId: "interrupted-fix", role: "dev" as const, status: "running" as const, goalOutcome: null },
];
const seededRuns = seededRunSpecs.map(({ id, taskId, role, status, goalOutcome }) => ({
  id, projectId: "p1", prompt: "x", worktreeName: `${role}-${id}`, status, createdAt: new Date(START).toISOString(), startedAt: null, finishedAt: null, sessionId: null, worktreePath: null,
  baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: null, lastActivity: null, mergedInto: null, mergeState: null, mergeNote: null, resolvesRunId: null,
  taskId, role, agentId: null, extraDirs: [], instructions: null, goalRounds: null,
  goalOutcome, goalFeedbackCount: 0, goalFeedback: null,
}));
mkdirSync(join(work, "tasks", "interrupted-diagnosis"), { recursive: true });
mkdirSync(join(work, "tasks", "interrupted-fix"), { recursive: true });

const stopsByRun: string[] = [];
const deps: OrchestratorDependencies = {
  store: {
    load: async () => ({ workspaces: [], projects: [{ id: "p1", name: "demo", repoPath: REPO_PATH }], runs: seededRuns, tasks: seededTasks, agents: [{ id: "a", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: ["p1"], commandAllowlist: [] }], workflows: [], issueSources: [], teamFile: null, repositorySettings: [] }),
    save: async () => undefined,
  },
  runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
  git: { resolveRepoRoot: async () => REPO_PATH, readHeadCommit: async () => "abc123" },
  startRun: (input): ClaudeRunHandle => {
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
  landingGit: {
    fetchTarget: async () => "origin/main",
    commitAll: async () => false,
    pushBranch: async () => undefined,
    createPullRequest: async () => "https://fake.invalid/pr/9",
    createIssue: async () => 101,
    enableAutoMerge: async () => undefined,
    pullRequestState: async () => "OPEN",
    ensureRemoteBranch: async () => undefined,
    mergeIntoBranch: async () => undefined,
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
  maxConcurrentRuns: 4,
  notify: () => undefined,
  reportError: (message, error) => console.error("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(nowMs),
  createId: () => `id${String(++idCounter).padStart(3, "0")}`,
};

const orchestrator = await RunOrchestrator.create(deps);
const resumed = orchestrator.listTasks().find((task) => task.id === "interrupted-dev");
const held = orchestrator.listTasks().find((task) => task.id === "interrupted-held");
console.log(`interrupted-dev -> stage=${resumed?.stage} retryCount=${resumed?.retryCount} stepIndex=${resumed?.stepIndex} isChecked=${resumed?.isChecked} isHeld=${resumed?.isHeld}`);
console.log(`interrupted-held -> stage=${held?.stage} retryCount=${held?.retryCount} stepIndex=${held?.stepIndex}`);
const ok = resumed?.stage === "backlog" && resumed.retryCount === 1 && resumed.stepIndex === 2 && resumed.isChecked && held?.stage === "on-hold" && held.retryCount === 1;
console.log(ok ? "PASS a restart puts interrupted tasks back at their step without spending a retry" : "FAIL");

await new Promise((done) => setTimeout(done, 500));
const seededRunIds = new Set(seededRunSpecs.map((spec) => spec.id));
const startedRoles = (taskId: string) => orchestrator.listRuns().filter((run) => run.taskId === taskId && !seededRunIds.has(run.id)).map((run) => run.role);
const diagnosing = orchestrator.listTasks().find((task) => task.id === "interrupted-diagnosis");
const fixing = orchestrator.listTasks().find((task) => task.id === "interrupted-fix");
const diagnosisRestarted = startedRoles("interrupted-diagnosis").join(",") === "diagnose" && diagnosing?.diagnosisCount === 1 && diagnosing.recovery?.kind === "goal";
console.log(`interrupted-diagnosis -> started=${startedRoles("interrupted-diagnosis").join(",") || "nothing"} stage=${diagnosing?.stage} diagnosisCount=${diagnosing?.diagnosisCount} recovery=${diagnosing?.recovery?.kind ?? "none"}`);
console.log(diagnosisRestarted ? "PASS a diagnosis cut off by a restart runs again instead of moving on to the review" : "FAIL a diagnosis cut off by a restart must run again");
const fixRestarted = startedRoles("interrupted-fix").join(",") === "dev" && fixing?.reviewRound === 1 && fixing.stage === "developing";
console.log(`interrupted-fix -> started=${startedRoles("interrupted-fix").join(",") || "nothing"} stage=${fixing?.stage} reviewRound=${fixing?.reviewRound}`);
console.log(fixRestarted ? "PASS a fix round cut off by a restart runs again before any new review" : "FAIL a fix round cut off by a restart must run again");
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const [afterDiagnosisStop] = await orchestrator.stopTasks(["interrupted-diagnosis"]);
const [afterFixStop] = await orchestrator.stopTasks(["interrupted-fix"]);
const refusedHeld = await orchestrator.stopTasks(["interrupted-held"]).then(() => "stopped", messageOf);
const stillRunning = orchestrator.listRuns().filter((run) => ["interrupted-diagnosis", "interrupted-fix"].includes(run.taskId ?? "") && run.status === "running").length;
console.log(`stop -> diagnosis task=${afterDiagnosisStop?.stage} retryable=${afterDiagnosisStop?.isRetryable} · fix task=${afterFixStop?.stage} retryable=${afterFixStop?.isRetryable} · running=${stillRunning} · held: ${refusedHeld}`);
const stopsWork = afterDiagnosisStop?.stage === "failed" && afterDiagnosisStop.isRetryable === false && afterFixStop?.stage === "failed" && afterFixStop.isRetryable === false && stillRunning === 0 && refusedHeld.includes("no agent running");
console.log(stopsWork ? "PASS stopping a task stops its agents and leaves it Stopped without an automatic retry; a task with nothing running is refused" : "FAIL stopping tasks");
process.exit(ok && diagnosisRestarted && fixRestarted && stopsWork ? 0 : 1);
