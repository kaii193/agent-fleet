import type { DaemonNotification, Run, RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import type { GitClient } from "../src/git.ts";
import { RunOrchestrator, OrchestratorError, type OrchestratorDependencies } from "../src/orchestrator.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../src/run-executor.ts";
import type { DaemonState } from "../src/state-store.ts";

const REPO_PATH = "C:/repos/demo";
const SUCCESS_RESULT: RunEvent = {
  kind: "result",
  subtype: "success",
  isError: false,
  sessionId: "session-1",
  numTurns: 2,
  totalCostUsd: 0.05,
  resultText: "done",
};
const CLEAN_EXIT: ClaudeRunExit = { outcome: "exited", exitCode: 0, stderrTail: "" };

interface FakeRun {
  input: StartClaudeRunInput;
  isStopCalled: boolean;
  finish(exit: ClaudeRunExit): void;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness(initialState: DaemonState = { projects: [], runs: [] }) {
  const startedRuns: FakeRun[] = [];
  const savedStates: DaemonState[] = [];
  const notifications: DaemonNotification[] = [];
  const deletionRequests: Array<{ worktreePath: string; isUnmergedBranchConfirmed: boolean }> = [];
  let idCounter = 0;

  const git: GitClient = {
    async resolveRepoRoot(path) {
      if (path.includes("not-a-repo")) throw new Error("fatal: not a git repository");
      return REPO_PATH;
    },
    async readHeadCommit() {
      return "abc123";
    },
  };

  const startRun = (input: StartClaudeRunInput): ClaudeRunHandle => {
    let resolveFinished: (exit: ClaudeRunExit) => void = () => undefined;
    const finished = new Promise<ClaudeRunExit>((resolve) => {
      resolveFinished = resolve;
    });
    const fake: FakeRun = { input, isStopCalled: false, finish: (exit) => resolveFinished(exit) };
    startedRuns.push(fake);
    return {
      pid: 1000 + startedRuns.length,
      finished,
      async stop() {
        fake.isStopCalled = true;
        resolveFinished({ outcome: "exited", exitCode: 1, stderrTail: "" });
      },
    };
  };

  const deps: OrchestratorDependencies = {
    store: {
      load: async () => initialState,
      save: async (state) => {
        savedStates.push(state);
      },
    },
    runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
    git,
    startRun,
    computeWorktreeDiff: async (worktreePath, baseCommit) => `diff of ${worktreePath} against ${baseCommit}`,
    deleteWorktree: async (location, isUnmergedBranchConfirmed) => {
      deletionRequests.push({ worktreePath: location.worktreePath, isUnmergedBranchConfirmed });
      const branch = `worktree-${location.worktreeName}`;
      if (location.worktreePath.includes("unmerged") && !isUnmergedBranchConfirmed) {
        return { outcome: "needs-confirmation", reason: "unmerged-branch", branch };
      }
      return { outcome: "deleted", branch };
    },
    agent: { executable: "claude", allowedTools: ["Read"], maxTurns: 5, maxBudgetUsd: 1, model: "sonnet" },
    maxConcurrentRuns: 2,
    notify: (notification) => notifications.push(notification),
    reportError: () => undefined,
    now: () => new Date("2026-11-30T00:00:00.000Z"),
    createId: () => `id${++idCounter}`,
  };

  return { deps, startedRuns, savedStates, notifications, deletionRequests };
}

async function createOrchestratorWithProject(initialState?: DaemonState) {
  const harness = createHarness(initialState);
  const orchestrator = await RunOrchestrator.create(harness.deps);
  const project = await orchestrator.addProject("C:\\repos\\demo");
  return { ...harness, orchestrator, project };
}

function statusOf(orchestrator: RunOrchestrator, runId: string): Run["status"] | undefined {
  return orchestrator.listRuns().find((run) => run.id === runId)?.status;
}

function persistedRun(overrides: Partial<Run>): Run {
  return {
    id: "old",
    projectId: "p1",
    prompt: "earlier work",
    worktreeName: "run-old",
    status: "running",
    createdAt: "2026-11-29T00:00:00.000Z",
    startedAt: "2026-11-29T00:00:01.000Z",
    finishedAt: null,
    sessionId: null,
    worktreePath: null,
    baseCommit: null,
    totalCostUsd: null,
    permissionDenialCount: 0,
    failureReason: null,
    ...overrides,
  };
}

describe("RunOrchestrator projects", () => {
  it("adds a project named after the repository root", async () => {
    const { project } = await createOrchestratorWithProject();

    expect(project).toEqual({ id: "id1", name: "demo", repoPath: REPO_PATH });
  });

  it("returns the existing project when the same repository is added twice", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();

    expect(await orchestrator.addProject("C:\\repos\\demo\\")).toBe(project);
    expect(orchestrator.listProjects()).toHaveLength(1);
  });

  it("rejects a path that is not a git repository", async () => {
    const orchestrator = await RunOrchestrator.create(createHarness().deps);

    await expect(orchestrator.addProject("C:\\not-a-repo")).rejects.toThrow("is not a git repository");
  });

  it("rejects an empty path", async () => {
    const orchestrator = await RunOrchestrator.create(createHarness().deps);

    await expect(orchestrator.addProject("  ")).rejects.toThrow(OrchestratorError);
  });
});

describe("RunOrchestrator runs", () => {
  it("starts claude in the project repository with a per-run worktree and the prompt", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();

    const run = await orchestrator.createRun(project.id, "  fix the bug  ");
    await settle();

    expect(run.worktreeName).toBe("run-id2");
    expect(startedRuns[0]?.input.cwd).toBe(REPO_PATH);
    expect(startedRuns[0]?.input.prompt).toBe("fix the bug");
    expect(startedRuns[0]?.input.args).toEqual(expect.arrayContaining(["--worktree", "run-id2", "--model", "sonnet"]));
  });

  it("queues runs beyond the concurrency limit and starts them as slots free up", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();

    const first = await orchestrator.createRun(project.id, "one");
    const second = await orchestrator.createRun(project.id, "two");
    const third = await orchestrator.createRun(project.id, "three");
    await settle();

    expect([statusOf(orchestrator, first.id), statusOf(orchestrator, second.id), statusOf(orchestrator, third.id)]).toEqual([
      "running",
      "running",
      "queued",
    ]);
    expect(startedRuns).toHaveLength(2);

    startedRuns[0]?.input.onEvent(SUCCESS_RESULT);
    startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();

    expect(statusOf(orchestrator, first.id)).toBe("succeeded");
    expect(statusOf(orchestrator, third.id)).toBe("running");
    expect(startedRuns).toHaveLength(3);
  });

  it("records session id, worktree path, cost and denials from the event stream", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();
    const onEvent = startedRuns[0]?.input.onEvent ?? (() => undefined);

    onEvent({ kind: "session-started", sessionId: "session-1", cwd: "C:/repos/demo/.claude/worktrees/run-id2", model: "m" });
    onEvent({ kind: "permission-denied", toolName: "Write", reason: "outside" });
    onEvent({ kind: "permission-denied", toolName: "Bash", reason: "mode" });
    onEvent(SUCCESS_RESULT);
    startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();

    expect(orchestrator.listRuns().find((candidate) => candidate.id === run.id)).toMatchObject({
      status: "succeeded",
      sessionId: "session-1",
      worktreePath: "C:/repos/demo/.claude/worktrees/run-id2",
      baseCommit: "abc123",
      totalCostUsd: 0.05,
      permissionDenialCount: 2,
      finishedAt: "2026-11-30T00:00:00.000Z",
    });
  });

  it("marks a run failed when claude reports an error result", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();

    startedRuns[0]?.input.onEvent({ ...SUCCESS_RESULT, subtype: "error_max_turns", isError: true });
    startedRuns[0]?.finish({ outcome: "exited", exitCode: 1, stderrTail: "" });
    await settle();

    const finished = orchestrator.listRuns().find((candidate) => candidate.id === run.id);
    expect(finished?.status).toBe("failed");
    expect(finished?.failureReason).toContain("error_max_turns");
  });

  it("persists the final state of every finished run", async () => {
    const { orchestrator, project, startedRuns, savedStates } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();

    startedRuns[0]?.input.onEvent(SUCCESS_RESULT);
    startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();

    expect(savedStates.at(-1)?.runs.find((candidate) => candidate.id === run.id)?.status).toBe("succeeded");
  });

  it("broadcasts run updates and run events", async () => {
    const { orchestrator, project, startedRuns, notifications } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();

    startedRuns[0]?.input.onEvent({ kind: "assistant-text", text: "hi" });

    expect(notifications).toContainEqual({ notification: "run-event", runId: run.id, event: { kind: "assistant-text", text: "hi" } });
    expect(notifications.some((entry) => entry.notification === "run-updated" && entry.run.status === "running")).toBe(true);
  });

  it("rejects a run for an unknown project", async () => {
    const { orchestrator } = await createOrchestratorWithProject();

    await expect(orchestrator.createRun("missing", "work")).rejects.toThrow("does not exist");
  });

  it("rejects an empty prompt", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();

    await expect(orchestrator.createRun(project.id, "   ")).rejects.toThrow("Prompt is required");
  });

  it("rejects an oversized prompt", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();

    await expect(orchestrator.createRun(project.id, "x".repeat(20_001))).rejects.toThrow("limit");
  });
});

describe("RunOrchestrator diff", () => {
  it("diffs the run worktree against the commit it started from", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();
    startedRuns[0]?.input.onEvent({ kind: "session-started", sessionId: "s", cwd: "C:/wt/run-id2", model: "m" });

    expect(await orchestrator.getRunDiff(run.id)).toBe("diff of C:/wt/run-id2 against abc123");
  });

  it("refuses to diff a run that has no worktree yet", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();
    await orchestrator.createRun(project.id, "one");
    await orchestrator.createRun(project.id, "two");
    const queued = await orchestrator.createRun(project.id, "three");

    await expect(orchestrator.getRunDiff(queued.id)).rejects.toThrow("has no worktree yet");
  });
});

describe("RunOrchestrator worktree deletion", () => {
  async function finishedRunWithWorktree(worktreePath: string) {
    const harness = await createOrchestratorWithProject();
    const run = await harness.orchestrator.createRun(harness.project.id, "work");
    await settle();
    harness.startedRuns[0]?.input.onEvent({ kind: "session-started", sessionId: "s", cwd: worktreePath, model: "m" });
    harness.startedRuns[0]?.input.onEvent(SUCCESS_RESULT);
    harness.startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();
    return { ...harness, run };
  }

  it("deletes the worktree of a finished run and forgets its path", async () => {
    const { orchestrator, run, deletionRequests } = await finishedRunWithWorktree("C:/wt/run-id2");

    const result = await orchestrator.deleteRunWorktree(run.id, false);

    expect(result).toEqual({ outcome: "deleted", branch: "worktree-run-id2" });
    expect(deletionRequests).toEqual([{ worktreePath: "C:/wt/run-id2", isUnmergedBranchConfirmed: false }]);
    expect(orchestrator.listRuns()[0]?.worktreePath).toBeNull();
  });

  it("keeps the worktree path when the unmerged branch still needs confirmation", async () => {
    const { orchestrator, run } = await finishedRunWithWorktree("C:/wt/unmerged");

    const result = await orchestrator.deleteRunWorktree(run.id, false);

    expect(result.outcome).toBe("needs-confirmation");
    expect(orchestrator.listRuns()[0]?.worktreePath).toBe("C:/wt/unmerged");
  });

  it("refuses to delete the worktree of a running run", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();

    await expect(orchestrator.deleteRunWorktree(run.id, true)).rejects.toThrow("stop it before deleting");
  });

  it("refuses when the run never got a worktree", async () => {
    const { orchestrator, project } = await createOrchestratorWithProject();
    await orchestrator.createRun(project.id, "one");
    await orchestrator.createRun(project.id, "two");
    const queued = await orchestrator.createRun(project.id, "three");
    await orchestrator.stopRun(queued.id);

    await expect(orchestrator.deleteRunWorktree(queued.id, true)).rejects.toThrow("has no worktree to delete");
  });
});

describe("RunOrchestrator stop", () => {
  it("stops a queued run without starting it", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    await orchestrator.createRun(project.id, "one");
    await orchestrator.createRun(project.id, "two");
    const queued = await orchestrator.createRun(project.id, "three");
    await settle();

    await orchestrator.stopRun(queued.id);
    startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();

    expect(statusOf(orchestrator, queued.id)).toBe("stopped");
    expect(startedRuns).toHaveLength(2);
  });

  it("kills a running run and marks it stopped", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();

    await orchestrator.stopRun(run.id);
    await settle();

    expect(startedRuns[0]?.isStopCalled).toBe(true);
    expect(statusOf(orchestrator, run.id)).toBe("stopped");
  });

  it("refuses to stop a finished run", async () => {
    const { orchestrator, project, startedRuns } = await createOrchestratorWithProject();
    const run = await orchestrator.createRun(project.id, "work");
    await settle();
    startedRuns[0]?.input.onEvent(SUCCESS_RESULT);
    startedRuns[0]?.finish(CLEAN_EXIT);
    await settle();

    await expect(orchestrator.stopRun(run.id)).rejects.toThrow("cannot be stopped");
  });
});

describe("RunOrchestrator restart", () => {
  const project = { id: "p1", name: "demo", repoPath: REPO_PATH };

  it("marks runs that were running when the daemon stopped as interrupted", async () => {
    const harness = createHarness({ projects: [project], runs: [persistedRun({ id: "old", status: "running" })] });

    const orchestrator = await RunOrchestrator.create(harness.deps);

    expect(orchestrator.listRuns()[0]).toMatchObject({ status: "interrupted", failureReason: expect.any(String) });
    expect(harness.savedStates.at(-1)?.runs[0]?.status).toBe("interrupted");
    expect(harness.startedRuns).toHaveLength(0);
  });

  it("resumes runs that were still queued", async () => {
    const harness = createHarness({ projects: [project], runs: [persistedRun({ id: "waiting", status: "queued", startedAt: null })] });

    const orchestrator = await RunOrchestrator.create(harness.deps);
    await settle();

    expect(statusOf(orchestrator, "waiting")).toBe("running");
    expect(harness.startedRuns).toHaveLength(1);
  });

  it("keeps finished runs untouched", async () => {
    const finished = persistedRun({ id: "done", status: "succeeded", finishedAt: "2026-11-29T00:01:00.000Z" });
    const harness = createHarness({ projects: [project], runs: [finished] });

    const orchestrator = await RunOrchestrator.create(harness.deps);

    expect(orchestrator.listRuns()[0]).toEqual(finished);
  });
});
