import { personWaitOf, type Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";

const spent = { rounds: 2, runs: 3, costUsd: 0, activeMs: 0, granted: 0 };
const task = (fields: Partial<Task>): Task =>
  ({ stage: "failed", devRunIds: ["r1"], spent, isStoppedByPerson: false, isRetryable: false, stopKind: null, needsPerson: null, failureReason: "why", readinessNote: null, isHeld: false, ...fields }) as Task;

const rescueGaveUp = { code: "left" as const, rootCause: "Two rules disagree.", why: "Left as it is", needed: "Pick one", rescues: 1, at: "2026-12-24T08:00:00.000Z" };

describe("personWaitOf", () => {
  it("does not count running, retrying or finished tasks", () => {
    expect(personWaitOf(task({ stage: "developing" }), true)).toBeNull();
    expect(personWaitOf(task({ isRetryable: true, stopKind: "blocked" }), true)).toBeNull();
    expect(personWaitOf(task({ stage: "done", stopKind: "stalled" }), true)).toBeNull();
  });

  it("allows waits before handover, a person's own stop, a task that cannot be a draft and a wait that never cleared", () => {
    expect(personWaitOf(task({ devRunIds: [], spent: { ...spent, rounds: 0 }, stopKind: "probe", needsPerson: "x" }), true)).toMatchObject({ code: "intake", allowed: true });
    expect(personWaitOf(task({ stage: "awaiting-approval", devRunIds: [] }), true)).toMatchObject({ code: "intake", allowed: true });
    expect(personWaitOf(task({ isStoppedByPerson: true }), true)).toMatchObject({ code: "stopped-by-person", allowed: true });
    expect(personWaitOf(task({ stopKind: "budget", needsPerson: "x" }), true)).toMatchObject({ code: "no-draft", allowed: true });
    expect(personWaitOf(task({ stopKind: "environment", needsPerson: "x" }), true)).toMatchObject({ code: "wait-exhausted", allowed: true });
  });

  it("allows a task the Task Rescue Worker gave up on, with its root cause, unless it still retries or a person stopped it", () => {
    expect(personWaitOf(task({ rescueGaveUp }), true)).toEqual({ code: "rescue-gave-up", allowed: true, reason: "Two rules disagree." });
    expect(personWaitOf(task({ rescueGaveUp, isRetryable: true }), true)).toBeNull();
    expect(personWaitOf(task({ rescueGaveUp, isStoppedByPerson: true }), true)).toMatchObject({ code: "stopped-by-person" });
  });

  it("flags every other wait after handover", () => {
    expect(personWaitOf(task({}), true)).toBeNull();
    expect(personWaitOf(task({}), false)).toMatchObject({ code: "rescue-off", allowed: false });
    expect(personWaitOf(task({ stage: "awaiting-approval" }), true)).toMatchObject({ code: "approval-after-handover", allowed: false });
    expect(personWaitOf(task({ stage: "on-hold" }), true)).toMatchObject({ code: "unknown", allowed: false });
    expect(personWaitOf(task({ needsPerson: "a diagnosis said so" }), true)).toMatchObject({ code: "unknown", allowed: false });
  });
});
