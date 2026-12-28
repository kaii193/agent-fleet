import { DEFAULT_ANTI_STUCK, type DaemonNotification, type RunEvent, type Task } from "@agent-fleet/shared";
import { vi } from "vitest";
import { RunOrchestrator, type OrchestratorDependencies } from "../../src/orchestrator.ts";
import type { ClaudeRunExit, StartClaudeRunInput } from "../../src/run-executor.ts";
import type { DaemonState } from "../../src/state-store.ts";

const REPO_PATH = "C:/repos/demo";
const SUCCESS: Extract<RunEvent, { kind: "result" }> = { kind: "result", subtype: "success", isError: false, sessionId: "s", numTurns: 1, totalCostUsd: 0, resultText: "done" };

// For vi.waitFor: its own limit of 1 second is too short when the whole suite keeps the computer busy.
export const WAIT = { timeout: 20_000, interval: 20 };

export interface StartedRun {
  input: StartClaudeRunInput;
  reportSuccess(): void;
  // finalText: the last message of the run, which its result carries.
  succeed(finalText?: string): void;
}

export type FleetOverrides = Partial<Omit<OrchestratorDependencies, "landingGit">> & { landingGit?: Partial<OrchestratorDependencies["landingGit"]> };

export async function createFleetIn(tasksRoot: string, { landingGit = {}, ...overrides }: FleetOverrides = {}) {
  const started: StartedRun[] = [];
  const saved: DaemonState[] = [];
  const notifications: DaemonNotification[] = [];
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  const state: DaemonState = {
    workspaces: [],
    projects: [{ id: "p1", name: "demo", repoPath: REPO_PATH }],
    runs: [],
    tasks: [],
    agents: [{ ...agent, id: "dev", name: "Dev", role: "dev" }, { ...agent, id: "reviewer", name: "Reviewer", role: "review" }],
    workflows: [{ id: "two", name: "Two steps", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] }],
    issueSources: [],
    teamFile: null,
    repositorySettings: [{ projectId: "p1", linkPaths: [], setupCommands: [], gates: [], reviewRounds: 20, landing: "local", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", testAccounts: [], antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false, codeReview: false } }],
  };
  let idCounter = 0;
  const deps: OrchestratorDependencies = {
    store: { load: async () => state, save: async (next) => void saved.push(next) },
    runLog: { append: () => undefined, close: async () => undefined, read: async () => [SUCCESS] },
    git: { resolveRepoRoot: async (path) => path, readHeadCommit: async () => "abc123" },
    startRun: (input) => {
      let finish: (exit: ClaudeRunExit) => void = () => undefined;
      const finished = new Promise<ClaudeRunExit>((resolve) => {
        finish = resolve;
      });
      started.push({
        input,
        reportSuccess: () => input.onEvent(SUCCESS),
        succeed: (finalText = "done") => {
          input.onEvent({ kind: "session-started", sessionId: "s", cwd: input.cwd, model: "fake" });
          input.onEvent({ ...SUCCESS, resultText: finalText });
          finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
        },
      });
      return { pid: undefined, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "" }) };
    },
    computeWorktreeDiff: async () => "",
    deleteWorktree: async (location) => ({ outcome: "deleted", branch: location.worktreeName }),
    gather: {
      mergeRun: async () => ({ outcome: "nothing-to-merge", integrationBranch: "fleet/1" }),
      prepareResolution: async () => ({ worktreePath: "C:/wt/resolve", baseCommit: "abc", conflictedFiles: ["a.txt"] }),
      completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/1", commit: "def" }),
    },
    autoGather: false,
    tasksRoot,
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async () => null,
    },
    skills: { listSkills: async () => [] },
    issueReader: { listLabeledIssues: async () => [] },
    issuePollMinutes: 0,
    prepareWorktree: async () => [],
    schedulerIntervalMs: 0,
    guardIntervalMs: 0,
    storage: {
      sizes: async () => ({ dataDir: "C:/data", runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
      removeRunFiles: async () => undefined,
      removeTaskFiles: async () => undefined,
      clearSweepReports: async () => 0,
      clearDaemonLog: async () => undefined,
    },
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: "sweeps" },
    landingGit: {
      fetchTarget: async () => "origin/main",
      commitAll: async () => false,
      pushBranch: async () => undefined,
      createPullRequest: async () => "https://example.invalid/pr/1",
      createIssue: async () => 101,
      enableAutoMerge: async () => undefined,
      pullRequestState: async () => "OPEN",
      pullRequestDetails: async () => ({ createdAt: "2026-01-01T00:00:00.000Z", checks: "none" }),
      ensureRemoteBranch: async () => undefined,
      mergeIntoBranch: async () => undefined,
      mergeForResolution: async () => [],
      mergeOntoNewBase: async () => ({ conflicted: [], previous: null }),
      abortMerge: async () => undefined,
      setPullRequestBase: async () => undefined,
      mergeCommitOf: async () => null,
      ...landingGit,
    },
    agent: { executable: "claude", allowedTools: ["Read"], maxTurns: null, maxBudgetUsd: null, model: null },
    maxConcurrentRuns: 2,
    endRunProcesses: async () => ({ isConfirmed: true, ended: [], remaining: [] }),
    notify: (notification) => void notifications.push(notification),
    reportError: () => undefined,
    now: () => new Date("2026-12-24T00:00:00.000Z"),
    createId: () => `id${++idCounter}-0000`,
    ...overrides,
  };
  const orchestrator = await RunOrchestrator.create(deps);
  await settle();
  return { orchestrator, started, saved, notifications };
}

export const settle = () => (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(20) : new Promise((done) => setTimeout(done, 20)));

export function createTask(orchestrator: RunOrchestrator) {
  return orchestrator.createTask({ homeProjectId: "p1", title: "Task", description: "Do it.\n\nDone when:\n- It works", goal: null, mode: { kind: "workflow", workflowId: "two" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null });
}

export async function createStateWithTasks(tasksRoot: string, tasks: readonly Partial<Task>[]): Promise<DaemonState> {
  const { orchestrator, saved } = await createFleetIn(tasksRoot);
  orchestrator.holdNewWork(true);
  for (const _ of tasks) await createTask(orchestrator);
  const state = structuredClone(saved.at(-1));
  if (!state) throw new Error("Nothing was saved");
  return { ...state, tasks: state.tasks.map((task, index) => ({ ...task, steps: state.workflows[0]?.steps ?? [], ...tasks[index] })) };
}
