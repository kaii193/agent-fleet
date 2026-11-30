import type { Project, Run } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { countRunsByStatus, formatElapsed, groupRunsByProject, selectAttentionRuns, summarizePrompt } from "./console-model";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const MVP: Project = { id: "p-mvp", name: "mvp", repoPath: "C:/GoFind/Projects/mvp" };
const METHOD: Project = { id: "p-method", name: "gofind-method", repoPath: "C:/GoFind/Projects/gofind-method" };

function makeRun(overrides: Partial<Run>): Run {
  return {
    id: "r1",
    projectId: MVP.id,
    prompt: "work",
    worktreeName: "run-r1",
    status: "running",
    createdAt: "2026-11-30T11:00:00.000Z",
    startedAt: "2026-11-30T11:00:00.000Z",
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

describe("countRunsByStatus", () => {
  it("counts every status, including ones with no runs", () => {
    const counts = countRunsByStatus([makeRun({ status: "running" }), makeRun({ status: "running" }), makeRun({ status: "failed" })]);

    expect(counts).toEqual({ running: 2, queued: 0, failed: 1, interrupted: 0, stopped: 0, succeeded: 0 });
  });
});

describe("groupRunsByProject", () => {
  it("gives each project with runs its own lane, newest run first", () => {
    const older = makeRun({ id: "older", createdAt: "2026-11-30T09:00:00.000Z" });
    const newer = makeRun({ id: "newer", createdAt: "2026-11-30T10:00:00.000Z" });

    const { activeLanes } = groupRunsByProject([MVP, METHOD], [older, newer]);

    expect(activeLanes).toHaveLength(1);
    expect(activeLanes[0]?.runs.map((run) => run.id)).toEqual(["newer", "older"]);
  });

  it("folds projects without runs into the idle list", () => {
    expect(groupRunsByProject([MVP, METHOD], [makeRun({})]).idleProjects).toEqual([METHOD]);
  });
});

describe("selectAttentionRuns", () => {
  it("returns failed and interrupted runs from the last 24 hours, newest first", () => {
    const failed = makeRun({ id: "failed", status: "failed", createdAt: "2026-11-30T08:00:00.000Z", finishedAt: "2026-11-30T08:30:00.000Z" });
    const interrupted = makeRun({ id: "interrupted", status: "interrupted", createdAt: "2026-11-30T09:00:00.000Z", finishedAt: "2026-11-30T09:10:00.000Z" });

    expect(selectAttentionRuns([failed, interrupted], NOW).map((run) => run.id)).toEqual(["interrupted", "failed"]);
  });

  it("leaves out runs that are healthy or failed more than a day ago", () => {
    const succeeded = makeRun({ status: "succeeded", finishedAt: "2026-11-30T11:30:00.000Z" });
    const stale = makeRun({ status: "failed", createdAt: "2026-11-28T08:00:00.000Z", finishedAt: "2026-11-28T08:30:00.000Z" });

    expect(selectAttentionRuns([succeeded, stale], NOW)).toEqual([]);
  });
});

describe("formatElapsed", () => {
  it("shows seconds under a minute", () => {
    expect(formatElapsed(makeRun({ startedAt: "2026-11-30T11:59:15.000Z" }), NOW)).toBe("45s");
  });

  it("shows minutes for a running run measured against now", () => {
    expect(formatElapsed(makeRun({ startedAt: "2026-11-30T11:42:00.000Z" }), NOW)).toBe("18m");
  });

  it("uses the finish time for a finished run", () => {
    const run = makeRun({ startedAt: "2026-11-30T08:00:00.000Z", finishedAt: "2026-11-30T09:05:00.000Z" });

    expect(formatElapsed(run, NOW)).toBe("1h 5m");
  });

  it("says when a run has not started", () => {
    expect(formatElapsed(makeRun({ status: "queued", startedAt: null }), NOW)).toBe("not started");
  });
});

describe("summarizePrompt", () => {
  it("uses the first non-empty line", () => {
    expect(summarizePrompt("\n  Fix the login bug  \nmore detail")).toBe("Fix the login bug");
  });
});
