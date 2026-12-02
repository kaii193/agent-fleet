import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import type { ClaudeRunExit, ClaudeRunHandle } from "../../packages/daemon/src/run-executor.ts";
import type { PullRequestDetails } from "../../packages/daemon/src/task-landing.ts";

const MS_PER_MINUTE = 60_000;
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
    revisionNote: null, failureReason: null, isRetryable: false, retryCount: 0, isChecked: false, isHeld: false, parentId: null, integrationBranch: null, createdAt: at, updatedAt: at, ...patch,
  };
}

function openLanding(prUrl: string): Task["landings"][number] {
  return { projectId: "p1", branch: "feat/x", prUrl, autoMerge: false, state: "open", note: "Waiting for a person to merge" };
}

const seededTasks = [
  seedTask("interrupted-dev", "Reviewing when the daemon stopped", { stage: "reviewing", steps: [{ role: "plan", agentId: "a", waitForApproval: false }, { role: "dev", agentId: "a", waitForApproval: false }, { role: "review", agentId: "a", waitForApproval: false }], stepIndex: 2, retryCount: 1, reviewRunId: "r1", isChecked: true }),
  seedTask("interrupted-held", "Held while developing", { stage: "developing", steps: [{ role: "plan", agentId: "a", waitForApproval: false }, { role: "dev", agentId: "a", waitForApproval: false }, { role: "review", agentId: "a", waitForApproval: false }], stepIndex: 1, retryCount: 1, devRunIds: ["r2"], isChecked: true, isHeld: true }),
];
const seededRuns = ["r1", "r2"].map((id) => ({
  id, projectId: "p1", prompt: "x", worktreeName: `run-${id}`, status: "interrupted" as const, createdAt: new Date(START).toISOString(), startedAt: null, finishedAt: null, sessionId: null, worktreePath: null,
  baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: null, lastActivity: null, mergedInto: null, mergeState: null, mergeNote: null, resolvesRunId: null,
  taskId: id === "r1" ? "interrupted-dev" : "interrupted-held", role: id === "r1" ? ("review" as const) : ("dev" as const), agentId: null, extraDirs: [], instructions: null, goalRounds: null,
  goalOutcome: null, goalFeedbackCount: 0, goalFeedback: null,
}));

const stopsByRun: string[] = [];
const deps: OrchestratorDependencies = {
  store: {
    load: async () => ({ workspaces: [], projects: [{ id: "p1", name: "demo", repoPath: REPO_PATH }], runs: seededRuns, tasks: seededTasks, agents: [], workflows: [], issueSources: [], teamFile: null, repositorySettings: [] }),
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
  maxConcurrentRuns: 2,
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
process.exit(ok ? 0 : 1);
