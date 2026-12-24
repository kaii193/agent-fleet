import type { Task, TaskStage, WorkflowStep } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import type { GroupKey } from "./board-groups";
import { formatClock } from "./format";
import { makeClosure, makeLanding, makeRescueGiveUp, makeTask, SAMPLE_NOW } from "./sample-task";
import { currentActivityOf } from "./task-detail-model";
import { dependencyNamesOf, dependencyWaitTextOf, statusLineOf } from "./task-status-line";

const LONG_TEXT = `Choose where to store the export ${"and explain the choice ".repeat(20)}`.trim();
const STAGES: TaskStage[] = ["on-hold", "backlog", "checking", "needs-input", "planning", "awaiting-approval", "developing", "reviewing", "landing", "done", "failed", "rejected", "not-needed"];
const step = (role: WorkflowStep["role"]): WorkflowStep => ({ role, agentId: "a1", waitForApproval: true });

const lineOf = (overrides: Partial<Task>, group: GroupKey = "decide", waitsFor: string[] = []) => statusLineOf(makeTask(overrides), { group, waitsFor });

describe("statusLineOf", () => {
  it.each(STAGES)("says something for a bare task in %s", (stage) => {
    expect(lineOf({ stage })).not.toBe("");
    expect(lineOf({ stage }, "retrying")).not.toBe("");
  });

  it("never shortens what a person must do", () => {
    expect(lineOf({ stage: "needs-input", readinessNote: LONG_TEXT })).toBe(LONG_TEXT);
    expect(lineOf({ stage: "failed", needsPerson: LONG_TEXT, failureReason: "other" })).toBe(LONG_TEXT);
    expect(lineOf({ stage: "failed", failureReason: `code: ${LONG_TEXT}\nmore` })).toBe(LONG_TEXT);
  });

  it("prefers the needed action, then the plain summary, over the raw reason", () => {
    const failureReason = "spec: Two rules disagree\nNeeded: pick one rule";

    expect(lineOf({ stage: "failed", failureReason, failureSummary: "Rules disagree" })).toBe("pick one rule");
    expect(lineOf({ stage: "failed", failureReason: "raw", failureSummary: "Plain" })).toBe("Plain");
  });

  it("says what to decide on a task the rescuer gave up on, unshortened", () => {
    expect(lineOf({ stage: "failed", failureReason: "raw", failureSummary: "Plain", rescueGaveUp: makeRescueGiveUp({ needed: LONG_TEXT }) }, "rescue-gave-up")).toBe(LONG_TEXT);
  });

  it("names which approval is waiting", () => {
    expect(lineOf({ stage: "awaiting-approval", steps: [step("plan")] })).toContain("Approve the plan");
    expect(lineOf({ stage: "awaiting-approval", steps: [step("plan"), step("review")], stepIndex: 1 })).toContain("Approve the finished review");
  });

  it("says when a failed task goes on", () => {
    const nextAttemptAt = "2026-12-24T13:30:00.000Z";

    expect(lineOf({ stage: "failed", isRetryable: true, nextAttemptAt, failureReason: "The service was down" }, "retrying")).toBe(`Retries by itself at ${formatClock(nextAttemptAt)} · The service was down`);
    expect(lineOf({ stage: "failed" }, "retrying")).toBe("Waiting for the Task Rescue Worker");
  });

  it("says what a waiting task waits for", () => {
    expect(lineOf({ stage: "backlog", isChecked: true }, "queued", ["#31", "Export"])).toBe("After #31, Export");
    expect(lineOf({ stage: "backlog" }, "queued")).toBe("Not checked yet");
    expect(lineOf({ stage: "on-hold", isChecked: true }, "on-hold")).toBe("Ready to start");
    expect(lineOf({ stage: "on-hold", checkRunId: "r1" }, "on-hold")).toBe("Supervisor is checking it");
    expect(lineOf({ stage: "on-hold", readinessNote: "Which page?" }, "on-hold", ["#31"])).toBe("Which page?");
  });

  it("says how a finished task ended", () => {
    expect(lineOf({ stage: "done", landings: [makeLanding("open")] }, "waiting-merge")).toContain("waiting for a merge");
    expect(lineOf({ stage: "done", landings: [makeLanding("merged")] }, "done")).toBe("Merged");
    expect(lineOf({ stage: "rejected", failureReason: "Already fixed" }, "rejected")).toBe("Rejected: Already fixed");
  });

  it("says who closed a task that is no longer needed, and where it was done", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const closedByFleet = makeClosure({ kind: "pull-request-closed", closedBy: "agent-fleet" });

    expect(lineOf({ stage: "not-needed", closure: closedByFleet }, "not-needed")).toBe("Closed by Agent Fleet: pull request https://example.invalid/pull/7 was closed without a merge, so nothing is left to fix on it.");
    expect(lineOf({ stage: "not-needed", closure: makeClosure({ reference: { kind: "commit", commit } }) }, "not-needed")).toBe(`Done elsewhere, marked by a person in the app: commit ${commit}.`);
    expect(lineOf({ stage: "not-needed", closure: makeClosure({ closedBy: "mcp-user" }) }, "not-needed")).toContain("marked by a person through MCP");
  });
});

describe("dependencyWaitTextOf", () => {
  const others = new Map([makeTask({ id: "a", title: "Export", stage: "done" }), makeTask({ id: "b", title: "Import", stage: "developing" }), makeTask({ id: "c", title: "Login (SHOP #31)", stage: "done" })].map((entry) => [entry.id, entry]));
  const textOf = (finish: string[], merge: string[]) => dependencyWaitTextOf(makeTask({ id: "t", dependencyWait: { finish, merge, reason: null } }), others);

  it("says whether it waits for a task to finish or for its merge", () => {
    expect(textOf(["b"], [])).toBe("After Import is finished");
    expect(textOf([], ["a"])).toBe("After Export is merged");
    expect(textOf(["b"], ["a", "c"])).toBe("After Import is finished and Export, #31 are merged");
  });

  it("wins over the names the app works out itself, and says nothing without a recorded wait", () => {
    expect(statusLineOf(makeTask({ stage: "backlog", isChecked: true }), { group: "queued", waitsFor: ["Import"], waitText: "After Export is merged" })).toBe("After Export is merged");
    expect(dependencyWaitTextOf(makeTask({}), others)).toBeNull();
  });
});

describe("currentActivityOf", () => {
  it("hides a file name in the title of the task it waits for", () => {
    const earlier = makeTask({ id: "earlier", title: "Fix rounding in src/refunds/calc.ts", stage: "on-hold" });
    const waiting = makeTask({ id: "waiting", stage: "backlog", isChecked: true, dependsOn: ["earlier"], dependencyWait: { finish: ["earlier"], merge: [], reason: null } });
    const board = { tasksById: new Map([[earlier.id, earlier], [waiting.id, waiting]]), now: SAMPLE_NOW, rescuerActs: false };

    expect(currentActivityOf(waiting, board, [])).toBe("After Fix rounding in (tệp) is finished");
  });
});

describe("dependencyNamesOf", () => {
  it("names only unfinished dependencies, by their issue number when they have one", () => {
    const others = [makeTask({ id: "a", title: "Add export (SHOP #31)" }), makeTask({ id: "b", stage: "done" }), makeTask({ id: "c", title: "A title that is much longer than the card allows" })];
    const task = makeTask({ id: "t", dependsOn: ["a", "b", "c", "gone"] });

    expect(dependencyNamesOf(task, new Map(others.map((entry) => [entry.id, entry])))).toEqual(["#31", "A title that is much longer …"]);
  });

  it("waits for a task Agent Fleet closed, not for one done elsewhere", () => {
    const others = [makeTask({ id: "a", title: "Closed by the fleet", stage: "not-needed", closure: makeClosure({ kind: "pull-request-merged", closedBy: "agent-fleet" }) }), makeTask({ id: "b", title: "Done elsewhere", stage: "not-needed", closure: makeClosure({}) })];

    expect(dependencyNamesOf(makeTask({ id: "t", dependsOn: ["a", "b"] }), new Map(others.map((entry) => [entry.id, entry])))).toEqual(["Closed by the fleet"]);
  });
});
