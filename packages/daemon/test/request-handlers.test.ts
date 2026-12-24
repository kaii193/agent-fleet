import { describe, expect, it } from "vitest";
import { RunOrchestrator } from "../src/orchestrator.ts";
import { createRequestHandlers, InvalidParamsError } from "../src/request-handlers.ts";

async function createEmptyOrchestrator(): Promise<RunOrchestrator> {
  return RunOrchestrator.create({
    store: { load: async () => ({ workspaces: [], projects: [], runs: [], tasks: [], agents: [], workflows: [], issueSources: [], teamFile: null, repositorySettings: [] }), save: async () => undefined },
    runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
    git: {
      resolveRepoRoot: async () => "C:/repo",
      readHeadCommit: async () => "abc",
    },
    startRun: () => {
      throw new Error("no runs expected");
    },
    computeWorktreeDiff: async () => "",
    gather: {
      mergeRun: async () => ({ outcome: "nothing-to-merge", integrationBranch: "fleet/20261130-0000" }),
      prepareResolution: async () => ({ worktreePath: "C:/wt/resolve", baseCommit: "abc", conflictedFiles: [] }),
      completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/20261130-0000", commit: "def" }),
    },
    autoGather: false,
    tasksRoot: "C:/data/tasks",
    skills: { listSkills: async () => [] },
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
    },
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async () => null,
    },
    deleteWorktree: async () => ({ outcome: "deleted", branch: "b" }),
    agent: { executable: "claude", allowedTools: ["Read"], maxTurns: 1, maxBudgetUsd: 1, model: null },
    maxConcurrentRuns: 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date(0),
    createId: () => "id",
  });
}

describe("createRequestHandlers", () => {
  it("acknowledges shutdown and asks the daemon to stop", async () => {
    let shutdownRequests = 0;
    const handlers = createRequestHandlers(await createEmptyOrchestrator(), () => {
      shutdownRequests += 1;
    });

    const result = await handlers.shutdown({});

    expect(result).toEqual({ acknowledged: true });
    expect(shutdownRequests).toBe(1);
  });

  it("reports the configured concurrency limit", async () => {
    const handlers = createRequestHandlers(await createEmptyOrchestrator(), () => undefined);

    expect(await handlers.getDaemonInfo({})).toEqual({
      maxConcurrentRuns: 1,
      autoGather: false,
      issuePollMinutes: 0,
      sweepMinutes: 0,
      pausedUntil: null,
      stuckMinutes: 20,
      agent: { model: null, allowedTools: ["Read"], maxTurns: 1, maxBudgetUsd: 1 },
      workers: [],
    });
  });

  it("rejects params with the wrong shape before reaching the orchestrator", async () => {
    const handlers = createRequestHandlers(await createEmptyOrchestrator(), () => undefined);

    await expect(handlers.createRun({ projectId: 42 })).rejects.toThrow(InvalidParamsError);
  });
});
