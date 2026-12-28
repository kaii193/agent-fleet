import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run, Task } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RUN_ID_ENV } from "../src/run-processes.ts";
import type { DaemonState } from "../src/state-store.ts";
import type { MessageUsage } from "../src/usage-reader.ts";
import { createFleetIn, createStateWithTasks, createTask, settle, WAIT, type FleetOverrides } from "./fixtures/fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const START = Date.parse("2026-12-24T00:00:00.000Z");
const MINUTE = 60_000;

let work = "";
let nowMs = START;
let openings = 0;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-restart-"));
  nowMs = START;
});

afterEach(() => {
  return removeFolder(work);
});

async function open(state: DaemonState, overrides: FleetOverrides = {}) {
  const opening = ++openings;
  let id = 0;
  let saved = structuredClone(state);
  const fleet = await createFleetIn(join(work, "tasks"), {
    store: { load: async () => structuredClone(state), save: async (next) => void (saved = structuredClone(next)) },
    prepareWorktree: async (repoPath, worktreeName) => {
      const worktree = join(repoPath, ".claude", "worktrees", worktreeName);
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
      return [];
    },
    now: () => new Date(nowMs),
    createId: () => `open${opening}-${++id}`,
    ...overrides,
  });
  const sessionStarts = (index: number, sessionId = `s${index}`) => {
    const run = fleet.started[index];
    run?.input.onEvent({ kind: "session-started", sessionId, cwd: run.input.cwd, model: "fake" });
  };
  const task = (): Task => {
    const [first] = fleet.orchestrator.listTasks();
    if (!first) throw new Error("The task is gone");
    return first;
  };
  const devRuns = (): Run[] => fleet.orchestrator.listRuns().filter((run) => run.role === "dev");
  return { ...fleet, sessionStarts, task, devRuns, savedNow: () => structuredClone(saved) };
}

async function openDeveloping(overrides: FleetOverrides = {}) {
  const empty = await createStateWithTasks(join(work, "tasks"), [{}]);
  const fleet = await open({ ...empty, tasks: [], runs: [], projects: [{ id: "p1", name: "demo", repoPath: join(work, "demo") }] }, overrides);
  await createTask(fleet.orchestrator);
  await vi.waitFor(() => expect(fleet.started).toHaveLength(1), WAIT);
  fleet.sessionStarts(0);
  await settle();
  return fleet;
}

const usageOf = (messageId: string, outputTokens: number): MessageUsage => ({ messageId, model: "claude-haiku-5-5", isFast: false, inputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, outputTokens, isComplete: true });

const changeTask = (state: DaemonState, patch: Partial<Task>): DaemonState => ({ ...state, tasks: state.tasks.map((task) => ({ ...task, ...patch })) });
const changeRuns = (state: DaemonState, patch: Partial<Run>): DaemonState => ({ ...state, runs: state.runs.map((run) => ({ ...run, ...patch })) });

describe("opening Agent Fleet again while an agent was working", () => {
  it("resumes the same run in its session without counting a round", async () => {
    const before = await openDeveloping();

    const after = await open(before.savedNow());
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);

    const input = after.started[0]?.input;
    expect(input?.args.join(" ")).toContain("--resume s0");
    expect(input?.cwd).toBe(before.started[0]?.input.cwd);
    expect(input?.env?.[RUN_ID_ENV]).toBe(before.devRuns()[0]?.id);
    expect(after.devRuns()).toHaveLength(1);
    expect(after.devRuns()[0]).toMatchObject({ status: "running", resumedAt: [new Date(nowMs).toISOString()], failureReason: null });
    expect(after.task()).toMatchObject({ stage: "developing", interruption: null });
    expect(after.task().spent).toEqual(before.task().spent);
  });

  it("counts the time up to the last sign of life and not the time it was closed", async () => {
    const before = await openDeveloping();
    nowMs = START + 10 * MINUTE;
    await before.orchestrator.runGuard();
    const state = before.savedNow();
    expect(state.runs[0]?.lastSeenAt).toBe(new Date(nowMs).toISOString());

    nowMs = START + 8 * 60 * MINUTE;
    const after = await open(state);
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);

    expect(after.devRuns()[0]).toMatchObject({ startedAt: new Date(START).toISOString(), finishedAt: null, sleptMs: 7 * 60 * MINUTE + 50 * MINUTE });
  });

  it("adds the cost of the part that was cut off to what the resumed agent reports", async () => {
    const before = await openDeveloping();
    before.started[0]?.input.onUsage?.(usageOf("m1", 200_000));
    await settle();
    expect(before.savedNow().runs[0]?.totalCostUsd).toBeCloseTo(0.1);

    const after = await open(before.savedNow());
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
    after.sessionStarts(0, "s0");
    after.started[0]?.input.onUsage?.(usageOf("m2", 300_000));
    expect(after.devRuns()[0]?.totalCostUsd).toBeCloseTo(0.25);
    after.started[0]?.input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: "s0", numTurns: 1, totalCostUsd: 0.15, resultText: "done" });

    expect(after.devRuns()[0]?.totalCostUsd).toBeCloseTo(0.25);
  });

  it("counts the cut-off part in the task when the session does not come back", async () => {
    const before = await openDeveloping();
    before.started[0]?.input.onUsage?.(usageOf("m1", 200_000));
    await settle();
    let starts = 0;

    const after = await open(before.savedNow(), {
      startRun: () => ({ pid: undefined, finished: ++starts === 1 ? Promise.resolve({ outcome: "exited", exitCode: 1, stderrTail: "No conversation found" }) : new Promise(() => undefined), stop: async () => undefined }),
    });
    await vi.waitFor(() => expect(starts).toBe(2), WAIT);

    expect(after.task().spent.costUsd).toBeCloseTo(0.1);
    expect(after.devRuns()[1]?.totalCostUsd).toBeNull();
  });

  it("keeps the round count when a fix round, or the time between two agents of a round, is cut off", async () => {
    const before = await openDeveloping();
    const state = before.savedNow();
    const devRunIds = state.runs.map((run) => run.id);
    const spent = { ...before.task().spent, rounds: 3 };

    const inFix = await open(changeTask(state, { fixRunIds: devRunIds, reviewRound: 1, spent }));
    await vi.waitFor(() => expect(inFix.started).toHaveLength(1), WAIT);
    expect(inFix.task()).toMatchObject({ reviewRound: 1, spent: { rounds: 3 } });

    const betweenAgents = await open(changeTask(changeRuns(state, { status: "succeeded" }), { fixRunIds: devRunIds, reviewRound: 1, spent }));
    await vi.waitFor(() => expect(betweenAgents.started).toHaveLength(1), WAIT);
    expect(betweenAgents.task()).toMatchObject({ reviewRound: 1, spent: { rounds: 3 } });
  });

  it("does not start a task whose stop by a person was saved just before a crash", async () => {
    const before = await openDeveloping();

    const after = await open(changeRuns(before.savedNow(), { stopRequestedAt: new Date(START).toISOString() }));
    await settle();

    expect(after.started).toHaveLength(0);
    expect(after.devRuns()[0]?.status).toBe("stopped");
    expect(after.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true });
  });

  it("keeps a task On hold until a person starts it, and resumes it then", async () => {
    const before = await openDeveloping();

    const after = await open(changeTask(before.savedNow(), { isHeld: true }));
    await settle();
    expect(after.started).toHaveLength(0);
    expect(after.task().stage).toBe("on-hold");

    await after.orchestrator.startTasks([after.task().id]);
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
    expect(after.started[0]?.input.args.join(" ")).toContain("--resume s0");
  });

  it("starts nothing while the old agent may still be running, and resumes once it is gone", async () => {
    const before = await openDeveloping();
    const [run] = before.devRuns();
    let isGone = false;
    const endRunProcesses = async () => (isGone ? { isConfirmed: true, ended: [], remaining: [] } : { isConfirmed: false, ended: [], remaining: [{ pid: 4242, runId: run?.id ?? "" }] });

    const after = await open(before.savedNow(), { endRunProcesses, schedulerIntervalMs: 20 });
    nowMs += MINUTE;
    await new Promise((done) => setTimeout(done, 100));
    expect(after.started).toHaveLength(0);
    expect(after.devRuns()[0]?.failureReason).toContain("process 4242");

    isGone = true;
    nowMs += MINUTE;
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
    expect(after.devRuns()[0]).toMatchObject({ status: "running", failureReason: null });
  });

  it("goes on when the scan for left-over commands fails and the agent itself is gone", async () => {
    const before = await openDeveloping();

    const after = await open(before.savedNow(), { endRunProcesses: () => Promise.reject(new Error("blocked by policy")) });

    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
  });

  it("resumes the cut-off repository and starts the one that was still queued", async () => {
    const before = await openDeveloping();
    const state = before.savedNow();
    const [first] = state.runs;
    if (!first) throw new Error("The run is gone");
    const queued: Run = { ...first, id: "queued", worktreeName: "dev-queued", status: "queued", sessionId: null, startedAt: null, pid: null };

    const after = await open(changeTask({ ...state, runs: [first, queued] }, { devRunIds: [first.id, queued.id] }));
    await vi.waitFor(() => expect(after.started).toHaveLength(2), WAIT);

    const resumes = after.started.filter(({ input }) => input.args.includes("--resume"));
    expect(resumes.map(({ input }) => input.env?.[RUN_ID_ENV])).toEqual([first.id]);
    expect(after.devRuns()).toHaveLength(2);
  });

  it("starts the step again in the same worktree when the session does not come back", async () => {
    const before = await openDeveloping();
    const exit = { outcome: "exited" as const, exitCode: 1, stderrTail: "No conversation found with session ID: s0" };
    let starts = 0;

    const after = await open(before.savedNow(), {
      startRun: () => ({ pid: undefined, finished: ++starts === 1 ? Promise.resolve(exit) : new Promise(() => undefined), stop: async () => undefined }),
    });
    await vi.waitFor(() => expect(starts).toBe(2), WAIT);

    const [old, replacement] = after.devRuns();
    expect(old).toMatchObject({ status: "interrupted", resumedAt: [], failureReason: expect.stringContaining("No conversation found") });
    expect(replacement).toMatchObject({ status: "running", worktreeName: old?.worktreeName, replacesRunId: old?.id });
    expect(after.task()).toMatchObject({ devRunIds: [replacement?.id], spent: { rounds: before.task().spent.rounds } });
  });

  describe("when the number of the old agent now belongs to a process whose start time cannot be read", () => {
    const REUSED_PID = 4;
    const openWithReusedPid = async (bootedAt: Date) => {
      const before = await openDeveloping();
      const state = changeRuns(before.savedNow(), { pid: REUSED_PID, spawnedAt: new Date(START).toISOString() });
      nowMs = START + 60 * MINUTE;
      const killProcessTree = vi.fn(async () => undefined);
      const after = await open(state, { isProcessAlive: () => true, processStartedAt: async () => null, bootedAt: () => bootedAt, killProcessTree });
      return { after, killProcessTree };
    };

    it("resumes without touching that process when the computer started after the agent", async () => {
      const { after, killProcessTree } = await openWithReusedPid(new Date(START + 30 * MINUTE));

      await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
      expect(after.started[0]?.input.args.join(" ")).toContain("--resume s0");
      expect(killProcessTree).not.toHaveBeenCalled();
    });

    it("waits when the computer was not restarted, because it may still be the agent", async () => {
      const { after, killProcessTree } = await openWithReusedPid(new Date(START - 30 * MINUTE));

      await settle();
      expect(after.started).toHaveLength(0);
      expect(after.devRuns()[0]?.failureReason).toContain(`process ${REUSED_PID}`);
      expect(killProcessTree).not.toHaveBeenCalled();
    });
  });

  it("no longer says that the old agent may be running once it is gone, also on a task On hold", async () => {
    const before = await openDeveloping();
    const [run] = before.devRuns();
    let isGone = false;
    const endRunProcesses = async () => (isGone ? { isConfirmed: true, ended: [], remaining: [] } : { isConfirmed: false, ended: [], remaining: [{ pid: 4242, runId: run?.id ?? "" }] });
    const after = await open(changeTask(before.savedNow(), { isHeld: true }), { endRunProcesses, schedulerIntervalMs: 20 });
    expect(after.devRuns()[0]?.failureReason).toContain("may still be running");
    const blockedState = after.savedNow();

    isGone = true;
    nowMs += MINUTE;
    await vi.waitFor(() => expect(after.devRuns()[0]?.failureReason).toBe("The daemon stopped while this run was active"), WAIT);
    expect(after.started).toHaveLength(0);

    const openedAgain = await open(blockedState);
    expect(openedAgain.devRuns()[0]?.failureReason).toBe("The daemon stopped while this run was active");
  });

  describe("when what was cut off is not continued", () => {
    const COST_SO_FAR = 0.4;
    const TIME_SO_FAR = 10 * MINUTE;

    const cutOffState = async (runPatch: Partial<Run> = {}): Promise<{ state: DaemonState; first: Run; queued: Run }> => {
      const before = await openDeveloping();
      const state = changeRuns(before.savedNow(), { totalCostUsd: COST_SO_FAR, lastSeenAt: new Date(START + TIME_SO_FAR).toISOString(), ...runPatch });
      const [first] = state.runs;
      if (!first) throw new Error("The run is gone");
      const queued: Run = { ...first, id: "queued", worktreeName: "dev-queued", status: "queued", sessionId: null, startedAt: null, pid: null, totalCostUsd: null, stopRequestedAt: null };
      nowMs = START + 60 * MINUTE;
      return { state: changeTask({ ...state, runs: [first, queued] }, { devRunIds: [first.id, queued.id] }), first, queued };
    };
    const editOf = (task: Task) => ({ title: "Changed", description: task.description, goal: task.goal, mode: task.mode, priority: task.priority, risk: task.risk, dependsOn: task.dependsOn, targetBranch: task.targetBranch, parentId: task.parentId, integrationBranch: task.integrationBranch });

    it("cancels the run that was still queued and counts the cut-off part once when a person edits the task", async () => {
      const { state, first, queued } = await cutOffState();
      const after = await open(changeTask(state, { isHeld: true }));

      await after.orchestrator.updateTask(after.task().id, editOf(after.task()));
      after.orchestrator.pumpTasks();
      await settle();

      const statusOf = (id: string) => after.orchestrator.listRuns().find((run) => run.id === id)?.status;
      expect(after.started).toHaveLength(0);
      expect([statusOf(first.id), statusOf(queued.id)]).toEqual(["interrupted", "stopped"]);
      expect(after.task().spent).toMatchObject({ costUsd: COST_SO_FAR, activeMs: TIME_SO_FAR });

      const openedAgain = await open(after.savedNow());
      expect(openedAgain.task().spent).toMatchObject({ costUsd: COST_SO_FAR, activeMs: TIME_SO_FAR });
    });

    it("counts a round of fixes once when a person edits the task it was cut off in", async () => {
      const { state, first } = await cutOffState();
      const spent = { rounds: 3, runs: 3, costUsd: 0, activeMs: 0, granted: 0 };
      const inFix = changeTask({ ...state, runs: [first] }, { devRunIds: [first.id], fixRunIds: [first.id], reviewRound: 1, spent, isHeld: true });
      const after = await open(inFix);

      await after.orchestrator.updateTask(after.task().id, editOf(after.task()));
      await after.orchestrator.startTasks([after.task().id]);
      await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);

      expect(after.task().spent.rounds).toBe(3);
    });

    it("counts the cut-off part when the task is closed as done elsewhere", async () => {
      const { state, first } = await cutOffState();
      const after = await open(changeTask({ ...state, runs: [first] }, { devRunIds: [first.id], isHeld: true }), { landingGit: { pullRequestState: async () => "MERGED" } });

      await after.orchestrator.closeTaskDoneElsewhere({ taskId: after.task().id, commit: null, pullRequest: "https://github.com/acme/shop/pull/7", closedBy: "app-user" });
      after.orchestrator.pumpTasks();
      await settle();

      expect(after.started).toHaveLength(0);
      expect(after.task().stage).toBe("not-needed");
      expect(after.task().spent.costUsd).toBeCloseTo(COST_SO_FAR);
    });

    it("counts the part before a stop by a person that a crash cut short, and starts nothing that was still queued", async () => {
      const { state, queued } = await cutOffState({ stopRequestedAt: new Date(START + TIME_SO_FAR).toISOString() });

      const after = await open(state);
      await settle();

      expect(after.started).toHaveLength(0);
      expect(after.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true });
      expect(after.task().spent).toMatchObject({ costUsd: COST_SO_FAR, activeMs: TIME_SO_FAR });
      expect(after.orchestrator.listRuns().find((run) => run.id === queued.id)?.status).toBe("stopped");
    });
  });
});
