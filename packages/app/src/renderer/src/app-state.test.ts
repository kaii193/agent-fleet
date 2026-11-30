import type { Run } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { appReducer, INITIAL_APP_STATE, sortRunsNewestFirst, type AppState } from "./app-state";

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

describe("sortRunsNewestFirst", () => {
  it("orders by creation time descending without mutating the input", () => {
    const runs = [makeRun({ id: "old", createdAt: "2026-11-29T00:00:00.000Z" }), makeRun({ id: "new" })];

    expect(sortRunsNewestFirst(runs).map((run) => run.id)).toEqual(["new", "old"]);
    expect(runs.map((run) => run.id)).toEqual(["old", "new"]);
  });
});
