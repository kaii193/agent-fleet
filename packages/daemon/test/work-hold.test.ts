import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ANTI_STUCK, type DaemonNotification, type Run, type RunEvent } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executableCommand } from "../src/executable-command.ts";
import { RunOrchestrator, type OrchestratorDependencies } from "../src/orchestrator.ts";
import type { ClaudeRunExit, StartClaudeRunInput } from "../src/run-executor.ts";
import type { DaemonState } from "../src/state-store.ts";
import { WORK_HOLD_LEASE_MS } from "../src/work-hold.ts";

const REPO_PATH = "C:/repos/demo";
const SUCCESS: RunEvent = { kind: "result", subtype: "success", isError: false, sessionId: "s", numTurns: 1, totalCostUsd: 0, resultText: "done" };
const CONFLICT = { outcome: "conflict" as const, integrationBranch: "fleet/1", conflictedFiles: ["a.txt"] };

interface StartedRun {
  input: StartClaudeRunInput;
  reportSuccess(): void;
  succeed(): void;
}

type FleetOverrides = Partial<Omit<OrchestratorDependencies, "landingGit">> & { landingGit?: Partial<OrchestratorDependencies["landingGit"]> };

async function createFleet({ landingGit = {}, ...overrides }: FleetOverrides = {}) {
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
        succeed: () => {
          input.onEvent({ kind: "session-started", sessionId: "s", cwd: input.cwd, model: "fake" });
          input.onEvent(SUCCESS);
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
    tasksRoot: join(work, "tasks"),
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

const settle = () => (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(20) : new Promise((done) => setTimeout(done, 20)));
const statusOf = (orchestrator: RunOrchestrator, id: string): Run["status"] | undefined => orchestrator.listRuns().find((run) => run.id === id)?.status;

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-work-hold-"));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(work, { recursive: true, force: true });
});

describe("holding new work for an app update", () => {
  it("keeps a new run queued while held and starts it on release", async () => {
    const { orchestrator, started } = await createFleet();

    expect(orchestrator.holdNewWork(true)).toEqual({ daemonPid: process.pid, isHoldingNewWork: true, runningTasks: 0, otherRuns: 0, isIdle: true });
    const run = await orchestrator.createRun("p1", "work");
    await settle();
    expect(statusOf(orchestrator, run.id)).toBe("queued");

    orchestrator.holdNewWork(false);
    await settle();
    expect(statusOf(orchestrator, run.id)).toBe("running");
    expect(started).toHaveLength(1);
  });

  it("starts the queue again when the app stops renewing the hold", async () => {
    vi.useFakeTimers();
    const { orchestrator } = await createFleet();
    orchestrator.holdNewWork(true);
    const run = await orchestrator.createRun("p1", "work");

    await vi.advanceTimersByTimeAsync(WORK_HOLD_LEASE_MS - 1_000);
    orchestrator.holdNewWork(true);
    await vi.advanceTimersByTimeAsync(WORK_HOLD_LEASE_MS - 1_000);
    expect(statusOf(orchestrator, run.id)).toBe("queued");

    await vi.advanceTimersByTimeAsync(2_000);
    expect(statusOf(orchestrator, run.id)).toBe("running");
    expect(orchestrator.getUpdateReadiness().isHoldingNewWork).toBe(false);
  });

  it("does not start a backlog task while held", async () => {
    const { orchestrator, started } = await createFleet();
    orchestrator.holdNewWork(true);
    await createTask(orchestrator);
    await settle();
    expect(started).toHaveLength(0);

    orchestrator.holdNewWork(false);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(orchestrator.getUpdateReadiness()).toMatchObject({ runningTasks: 1, otherRuns: 0, isIdle: false });
  });

  it("keeps the next step of a running task queued, and is idle only after the step is recorded", async () => {
    const { orchestrator, started, saved } = await createFleet();
    await createTask(orchestrator);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    orchestrator.holdNewWork(true);

    started[0]?.succeed();
    await vi.waitFor(() => expect(orchestrator.getUpdateReadiness().isIdle).toBe(true), { interval: 1 });
    const savedRuns = saved.at(-1)?.runs.map((run) => run.status);
    expect(savedRuns).toEqual(["succeeded", "queued"]);
    expect(started).toHaveLength(1);

    orchestrator.holdNewWork(false);
    await vi.waitFor(() => expect(started).toHaveLength(2));
  });

  it("is not idle while the work after a run is unfinished", async () => {
    let finishMerge: () => void = () => undefined;
    const merging = new Promise<void>((resolve) => {
      finishMerge = resolve;
    });
    const { orchestrator, started } = await createFleet({
      autoGather: true,
      gather: {
        mergeRun: async () => {
          await merging;
          return { outcome: "nothing-to-merge", integrationBranch: "fleet/1" };
        },
        prepareResolution: async () => ({ worktreePath: "C:/wt", baseCommit: "abc", conflictedFiles: [] }),
        completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/1", commit: "def" }),
      },
    });
    const run = await orchestrator.createRun("p1", "work");
    await settle();
    started[0]?.succeed();
    await settle();
    expect(statusOf(orchestrator, run.id)).toBe("succeeded");
    expect(orchestrator.getUpdateReadiness()).toMatchObject({ otherRuns: 0, isIdle: false });

    finishMerge();
    await settle();
    expect(orchestrator.getUpdateReadiness().isIdle).toBe(true);
  });

  it("still starts the run that resolves a conflict, because a gather waits for it", async () => {
    const { orchestrator, started } = await createFleet({
      autoGather: true,
      gather: {
        mergeRun: async () => CONFLICT,
        prepareResolution: async () => ({ worktreePath: "C:/wt/resolve", baseCommit: "abc", conflictedFiles: ["a.txt"] }),
        completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/1", commit: "def" }),
      },
    });
    await orchestrator.createRun("p1", "work");
    await settle();
    orchestrator.holdNewWork(true);
    started[0]?.succeed();
    await settle();
    expect(started).toHaveLength(2);
    expect(orchestrator.getUpdateReadiness()).toMatchObject({ otherRuns: 1, isIdle: false });

    started[1]?.succeed();
    await settle();
    expect(orchestrator.getUpdateReadiness().isIdle).toBe(true);
  });

  it("leaves a stacked pull request alone when the hold begins during a check, and follows it after release", async () => {
    const earlierUrl = "https://example.invalid/pr/1";
    const laterUrl = "https://example.invalid/pr/2";
    const first = await createFleet();
    first.orchestrator.holdNewWork(true);
    const { id: laterTaskId } = await createTask(first.orchestrator);
    const state = structuredClone(first.saved.at(-1));
    if (!state) throw new Error("Nothing was saved");
    state.tasks = state.tasks.map((task) => ({
      ...task,
      stage: "done",
      stack: { taskId: "earlier", prUrl: earlierUrl, branch: "feat/earlier", head: "abc", closedAt: null },
      landings: [{ projectId: "p1", branch: "feat/later", prUrl: laterUrl, autoMerge: false, state: "open", note: null }],
    }));
    const readUrls: string[] = [];
    let finishFirstRead: () => void = () => undefined;
    const firstRead = new Promise<void>((resolve) => {
      finishFirstRead = resolve;
    });
    const pushBranch = vi.fn(async () => undefined);
    const setPullRequestBase = vi.fn(async () => undefined);
    const { orchestrator } = await createFleet({
      store: { load: async () => state, save: async () => undefined },
      landingGit: {
        pullRequestState: async (_repoPath, url) => {
          readUrls.push(url);
          if (url === laterUrl) await firstRead;
          return url === earlierUrl ? "CLOSED" : "OPEN";
        },
        pushBranch,
        setPullRequestBase,
      },
    });
    orchestrator.pumpTasks();
    await vi.waitFor(() => expect(readUrls).toContain(laterUrl));

    orchestrator.holdNewWork(true);
    finishFirstRead();
    await vi.waitFor(() => expect(orchestrator.getUpdateReadiness().isIdle).toBe(true));
    expect(readUrls).not.toContain(earlierUrl);
    expect(orchestrator.listTasks().find((task) => task.id === laterTaskId)?.stage).toBe("done");
    expect(pushBranch).not.toHaveBeenCalled();
    expect(setPullRequestBase).not.toHaveBeenCalled();

    orchestrator.holdNewWork(false);
    await vi.waitFor(() => expect(orchestrator.listTasks().find((task) => task.id === laterTaskId)?.stage).toBe("failed"));
    expect(readUrls).toContain(earlierUrl);
  });

  it("saves nothing about the hold", async () => {
    const { orchestrator, saved } = await createFleet();
    const before = Object.keys(saved.at(-1) ?? {});
    orchestrator.holdNewWork(true);
    await orchestrator.createRun("p1", "work");
    expect(Object.keys(saved.at(-1) ?? {})).toEqual(before);
    expect(JSON.stringify(saved.at(-1))).not.toMatch(/hold|lease/i);
  });
});

describe("passing a task that stopped because the earlier pull request was closed", () => {
  const EARLIER_URL = "https://example.invalid/pr/1";
  const OWN_URL = "https://example.invalid/pr/2";

  async function createStoppedLaterTask(stepIndex: number, earlierState: "OPEN" | "CLOSED") {
    const first = await createFleet();
    first.orchestrator.holdNewWork(true);
    const { id } = await createTask(first.orchestrator);
    const state = structuredClone(first.saved.at(-1));
    if (!state) throw new Error("Nothing was saved");
    const steps = state.workflows[0]?.steps ?? [];
    state.tasks = state.tasks.map((task) => ({
      ...task,
      stage: "failed",
      steps,
      stepIndex,
      needsPerson: "The earlier pull request was closed",
      isStoppedByPerson: true,
      stack: { taskId: "earlier", prUrl: EARLIER_URL, branch: "feat/earlier", head: "abc", closedAt: "2026-12-23T00:00:00.000Z" },
      landings: stepIndex < steps.length ? [] : [{ projectId: "p1", branch: "feat/later", prUrl: OWN_URL, autoMerge: false, state: "open", note: null }],
    }));
    const { orchestrator } = await createFleet({
      store: { load: async () => state, save: async () => undefined },
      landingGit: { pullRequestState: async (_repoPath, url) => (url === EARLIER_URL ? earlierState : "OPEN") },
    });
    return { orchestrator, id, laterTask: () => orchestrator.listTasks().find((task) => task.id === id) };
  }

  it.each([
    ["in the middle of its steps", 1, 1],
    ["while its own pull request waited to be merged", 2, 0],
  ])("lets it follow the reopened pull request again when it stopped %s", async (_when, stepIndex, passedSteps) => {
    const { orchestrator, id, laterTask } = await createStoppedLaterTask(stepIndex, "OPEN");

    await orchestrator.passTask(id);

    expect(laterTask()).toMatchObject({ stage: "done", needsPerson: null, stack: { prUrl: EARLIER_URL, closedAt: null } });
    expect(laterTask()?.passedSteps).toHaveLength(passedSteps);
  });

  it("refuses while the earlier pull request is still closed", async () => {
    const { orchestrator, id, laterTask } = await createStoppedLaterTask(1, "CLOSED");

    await expect(orchestrator.passTask(id)).rejects.toThrow(EARLIER_URL);

    expect(laterTask()).toMatchObject({ stage: "failed", passedSteps: [], stack: { closedAt: "2026-12-23T00:00:00.000Z" } });
  });
});

describe("stopping the agents because the daemon shuts down", () => {
  const reopen = (saved: DaemonState[]) => {
    const state = structuredClone(saved.at(-1));
    if (!state) throw new Error("Nothing was saved");
    return createFleet({ store: { load: async () => state, save: async () => undefined }, createId: () => `again${++reopenedIds}-0000` });
  };
  let reopenedIds = 0;

  it("lets every running task go on after the restart, however many run", async () => {
    const { orchestrator, started, saved } = await createFleet();
    await createTask(orchestrator);
    await createTask(orchestrator);
    await vi.waitFor(() => expect(started).toHaveLength(2));

    expect(await orchestrator.stopAgentsForShutdown()).toBe(2);
    await settle();
    expect(saved.at(-1)?.runs.map((run) => run.status)).toEqual(["running", "running"]);
    expect(saved.at(-1)?.tasks.map((task) => task.stage)).toEqual(["developing", "developing"]);

    const reopened = await reopen(saved);
    await vi.waitFor(() => expect(reopened.started).toHaveLength(2));
    expect(reopened.orchestrator.listRuns().map((run) => run.status).sort()).toEqual(["interrupted", "interrupted", "running", "running"]);
  });

  it("does not count a run as failed when it was cut off after its result", async () => {
    const { orchestrator, started } = await createFleet();
    const run = await orchestrator.createRun("p1", "work");
    await settle();
    started[0]?.reportSuccess();

    await orchestrator.stopAgentsForShutdown();
    await settle();
    expect(statusOf(orchestrator, run.id)).toBe("running");
  });

  it("keeps the outcome of a run that ended by itself or was stopped by a person", async () => {
    const { orchestrator, started } = await createFleet();
    const finished = await orchestrator.createRun("p1", "work");
    const stopped = await orchestrator.createRun("p1", "work");
    await settle();

    const stopping = orchestrator.stopRun(stopped.id);
    started[0]?.succeed();
    await Promise.all([stopping, orchestrator.stopAgentsForShutdown()]);
    await settle();
    expect(statusOf(orchestrator, finished.id)).toBe("succeeded");
    expect(statusOf(orchestrator, stopped.id)).toBe("stopped");
  });

  it("starts neither a queued run nor a waiting task in the place of a stopped agent", async () => {
    const { orchestrator, started } = await createFleet({ maxConcurrentRuns: 1 });
    await orchestrator.createRun("p1", "work");
    const queued = await orchestrator.createRun("p1", "work");
    await createTask(orchestrator);
    await settle();

    await orchestrator.stopAgentsForShutdown();
    orchestrator.pumpTasks();
    await settle();
    expect(statusOf(orchestrator, queued.id)).toBe("queued");
    expect(started).toHaveLength(1);
  });

  it.each([
    ["is ready", () => undefined],
    ["fails", () => Promise.reject(new Error("interrupted"))],
  ])("starts no agent when the worktree %s after the shutdown began, and does not fail the run", async (_name, endPreparation) => {
    let continuePreparation: () => void = () => undefined;
    const preparing = new Promise<void>((resolve) => {
      continuePreparation = resolve;
    });
    const { orchestrator, started } = await createFleet({
      prepareWorktree: async () => {
        await preparing;
        await endPreparation();
        return [];
      },
    });
    const run = await orchestrator.createRun("p1", "work");
    await settle();

    await orchestrator.stopAgentsForShutdown();
    continuePreparation();
    await settle();
    expect(started).toHaveLength(0);
    expect(statusOf(orchestrator, run.id)).toBe("running");
  });
});

function createTask(orchestrator: RunOrchestrator) {
  return orchestrator.createTask({ homeProjectId: "p1", title: "Task", description: "Do it.\n\nDone when:\n- It works", goal: null, mode: { kind: "workflow", workflowId: "two" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null });
}

describe("executableCommand", () => {
  it("runs a normal executable as it is", () => {
    expect(executableCommand("claude")).toEqual({ file: "claude", prefix: [] });
  });

  it("runs a script with this node", () => {
    expect(executableCommand("C:/fakes/agent.mjs")).toEqual({ file: process.execPath, prefix: ["C:/fakes/agent.mjs"] });
  });
});
