import type { Run } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { appReducer, INITIAL_APP_STATE, type AppState } from "./app-state";

function makeRun(overrides: Partial<Run>): Run {
  return {
    id: "r1",
    projectId: "p1",
    prompt: "work",
    worktreeName: "run-r1",
    status: "queued",
    createdAt: "2026-11-30T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    sessionId: null,
    worktreePath: null,
    baseCommit: null,
    totalCostUsd: null,
    permissionDenialCount: 0,
    failureReason: null,
    lastActivity: null,
    mergedInto: null,
    mergeState: null,
    mergeNote: null,
    resolvesRunId: null,
    taskId: null,
    role: "adhoc",
    agentId: null,
    instructions: null,
    goalRounds: null,
    goalOutcome: null,
    goalFeedbackCount: 0,
    goalFeedback: null,
    extraDirs: [],
    ...overrides,
  };
}

describe("appReducer", () => {
  it("replaces an existing run when an update arrives", () => {
    const state: AppState = { ...INITIAL_APP_STATE, runs: [makeRun({ status: "queued" })] };

    const next = appReducer(state, { type: "run-updated", run: makeRun({ status: "running" }) });

    expect(next.runs).toEqual([makeRun({ status: "running" })]);
  });

  it("adds a run it has not seen before", () => {
    const next = appReducer(INITIAL_APP_STATE, { type: "run-updated", run: makeRun({ id: "new" }) });

    expect(next.runs.map((run) => run.id)).toEqual(["new"]);
  });

  it("appends live events only for the selected run", () => {
    const selected = appReducer(INITIAL_APP_STATE, { type: "run-selected", runId: "r1", events: [] });
    const event = { kind: "assistant-text", text: "hi" } as const;

    const withSelectedEvent = appReducer(selected, { type: "run-event-received", runId: "r1", event });
    const withOtherEvent = appReducer(withSelectedEvent, { type: "run-event-received", runId: "other", event });

    expect(withOtherEvent.selectedRunEvents).toEqual([event]);
  });

  it("does not mutate the previous state", () => {
    const state: AppState = { ...INITIAL_APP_STATE, runs: [makeRun({})] };
    const snapshot = structuredClone(state);

    appReducer(state, { type: "run-updated", run: makeRun({ status: "failed" }) });

    expect(state).toEqual(snapshot);
  });

  it("raises and dismisses an error message", () => {
    const raised = appReducer(INITIAL_APP_STATE, { type: "error-raised", message: "boom" });

    expect(raised.errorMessage).toBe("boom");
    expect(appReducer(raised, { type: "error-dismissed" }).errorMessage).toBeNull();
  });
});

describe("appReducer selection and filters", () => {
  it("closes the run drawer and drops its events", () => {
    const selected = appReducer(INITIAL_APP_STATE, { type: "run-selected", runId: "r1", events: [{ kind: "assistant-text", text: "hi" }] });

    const closed = appReducer(selected, { type: "run-deselected" });

    expect(closed.selectedRunId).toBeNull();
    expect(closed.selectedRunEvents).toEqual([]);
  });

  it("filters to one project and back to all", () => {
    const filtered = appReducer(INITIAL_APP_STATE, { type: "filter-changed", filter: { kind: "project", id: "p1" } });

    expect(filtered.filter).toEqual({ kind: "project", id: "p1" });
    expect(appReducer(filtered, { type: "filter-changed", filter: { kind: "all" } }).filter).toEqual({ kind: "all" });
  });

  it("stores the daemon's concurrency limit with the snapshot", () => {
    const loaded = appReducer(INITIAL_APP_STATE, { type: "snapshot-loaded", projects: [], runs: [], daemonInfo: { maxConcurrentRuns: 3, autoGather: true, issuePollMinutes: 5, sweepMinutes: 30, stuckMinutes: 20, pausedUntil: null, agent: { model: null, allowedTools: ["Read"], maxTurns: 30, maxBudgetUsd: 2 }, workers: [] } });

    expect(loaded.daemonInfo?.maxConcurrentRuns).toBe(3);
  });
});
