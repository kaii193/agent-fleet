import { describe, expect, it } from "vitest";
import type { Run } from "@agent-fleet/shared";
import { GOAL_CONDITION_LIMIT } from "../src/goal-text.ts";
import { activeMsOf, downtimeMs, KEPT_WORK_NOTE, MAX_RESUMES, remainingGoalRounds, replacementOf, RESUME_NOTE, resumeBlocker, resumePromptOf } from "../src/run-continuation.ts";

const NOTE_WRAPPER_LENGTH = " ()".length;
const LOST_WORK = /The worktree of this step was lost/;

const createRun = (patch: Partial<Run> = {}): Run => ({
  id: "old", projectId: "p1", prompt: "/goal it works", worktreeName: "dev-old", status: "interrupted", createdAt: "2026-12-24T00:00:00.000Z", startedAt: "2026-12-24T00:00:00.000Z",
  finishedAt: "2026-12-24T00:10:00.000Z", sessionId: "s", worktreePath: null, baseCommit: "abc", totalCostUsd: null, permissionDenialCount: 0, failureReason: null, lastActivity: null, mergedInto: null,
  mergeState: null, mergeNote: null, resolvesRunId: null, taskId: "t1", role: "dev", agentId: "dev", extraDirs: [], instructions: "Do it.", goalRounds: 5, goalOutcome: null, goalFeedbackCount: 0, goalFeedback: null, pid: 7, ...patch,
});
const replace = (old: Run, patch: Partial<Parameters<typeof replacementOf>[1]> = {}) => replacementOf(old, { id: "new", createdAt: "2026-12-24T01:00:00.000Z", isWorktreePresent: true, lastSnapshot: null, ...patch });

describe("resumeBlocker", () => {
  it.each([
    ["a run with a session and a worktree", {}, true, null],
    ["a lost worktree", {}, false, "its worktree is gone"],
    ["a run without a session", { sessionId: null }, true, "it has no session"],
    ["a run resumed one time less than the limit", { resumedAt: Array(MAX_RESUMES - 1).fill("x") }, true, null],
    ["a run resumed as often as allowed", { resumedAt: Array(MAX_RESUMES).fill("x") }, true, "it was already resumed 3 times"],
  ])("judges %s", (_name, patch, isWorktreePresent, reason) => {
    expect(resumeBlocker(createRun(patch), isWorktreePresent)).toBe(reason);
  });
});

describe("resumePromptOf", () => {
  it("sends the goal again with the interruption note", () => {
    expect(resumePromptOf("/goal it works")).toEqual({ text: `/goal it works (${RESUME_NOTE})`, sendsGoal: true });
  });

  it("sends only the note to a run without a goal", () => {
    expect(resumePromptOf("Write the plan")).toEqual({ text: RESUME_NOTE, sendsGoal: false });
  });

  it("leaves the goal out only when it no longer fits with the note", () => {
    const longest = "x".repeat(GOAL_CONDITION_LIMIT - RESUME_NOTE.length - NOTE_WRAPPER_LENGTH);
    expect(resumePromptOf(`/goal ${longest}`).sendsGoal).toBe(true);
    expect(resumePromptOf(`/goal ${longest}x`)).toEqual({ text: RESUME_NOTE, sendsGoal: false });
  });
});

describe("time and goal rounds of a resumed run", () => {
  it("keeps at least one goal round", () => {
    expect(remainingGoalRounds(createRun({ goalFeedbackCount: 2 }))).toBe(3);
    expect(remainingGoalRounds(createRun({ goalFeedbackCount: 9 }))).toBe(1);
    expect(remainingGoalRounds(createRun({ goalRounds: null }))).toBeNull();
  });

  it("counts the work and not the time the daemon was off", () => {
    const run = createRun();
    const back = new Date("2026-12-24T08:10:00.000Z");
    const sleptMs = downtimeMs(run, back);
    expect(sleptMs).toBe(8 * 60 * 60_000);
    expect(activeMsOf({ ...run, sleptMs }, new Date("2026-12-24T08:15:00.000Z"))).toBe(15 * 60_000);
  });
});

describe("replacementOf", () => {
  it("goes on in the worktree that is still there and says that unfinished work is in it", () => {
    const replacement = replace(createRun());
    expect(replacement).toMatchObject({ id: "new", worktreeName: "dev-old", baseCommit: "abc", prompt: "/goal it works", instructions: `Do it.\n${KEPT_WORK_NOTE}`, replacesRunId: "old", restoreCommit: null });
    expect(replacement.sessionId).toBeUndefined();
  });

  it("starts from the last snapshot when the worktree is lost", () => {
    const replacement = replace(createRun(), { isWorktreePresent: false, lastSnapshot: "snap" });
    expect(replacement).toMatchObject({ worktreeName: "dev-new", baseCommit: "abc", restoreCommit: "snap" });
    expect(replacement.instructions).toMatch(LOST_WORK);
  });

  it("starts from the base when the worktree is lost and nothing was saved", () => {
    expect(replace(createRun(), { isWorktreePresent: false })).toMatchObject({ worktreeName: "dev-new", baseCommit: null, restoreCommit: null });
  });

  it("gives no snapshot to a run that does not write code", () => {
    expect(replace(createRun({ role: "review", prompt: "Review it" }), { isWorktreePresent: false, lastSnapshot: "snap" }).restoreCommit).toBeNull();
  });

  it("adds nothing for an agent that never started", () => {
    expect(replace(createRun({ pid: null, sessionId: null }))).toMatchObject({ worktreeName: "dev-new", instructions: "Do it." });
  });

  it("carries one note after several replacements", () => {
    const first = replace(createRun({ role: "plan", prompt: "Write the plan", worktreeName: "plan-old" }));
    const second = replace(createRun({ role: "plan", prompt: first.prompt, worktreeName: "plan-old" }));
    expect(second.prompt).toBe(`Write the plan\n${KEPT_WORK_NOTE}`);
  });
});
