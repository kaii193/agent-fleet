import type { Task, WorkflowStep } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, BOARD_GROUPS, groupKeyOf, sortForGroup, type GroupKey } from "./board-groups";
import { makeClosure, makeLanding, makeRescueGiveUp, makeTask, SAMPLE_NOW } from "./sample-task";

const EIGHT_DAYS_AGO = "2026-12-16T11:00:00.000Z";
const steps: WorkflowStep[] = [{ role: "dev", agentId: "a1", waitForApproval: false }];

function groupOf(overrides: Partial<Task>, { rescuerActs = true, others = [] }: { rescuerActs?: boolean; others?: Task[] } = {}): GroupKey {
  const task = makeTask(overrides);
  return groupKeyOf(task, { tasksById: new Map([task, ...others].map((entry) => [entry.id, entry])), now: SAMPLE_NOW, rescuerActs });
}

describe("BOARD_COLUMNS", () => {
  it("lists the columns with what needs a person first", () => {
    expect(BOARD_COLUMNS.map((column) => column.title)).toEqual(["Needs you", "Agent chưa sửa được", "Waiting", "Agents working", "Finished"]);
  });

  it("collapses only rejected, no longer needed and archived at the start", () => {
    expect(BOARD_GROUPS.filter((group) => group.startsCollapsed).map((group) => group.key)).toEqual(["rejected", "not-needed", "archived"]);
  });
});

describe("groupKeyOf", () => {
  const cases: [string, Partial<Task>, GroupKey, { rescuerActs?: boolean; others?: Task[] }?][] = [
    ["needs-input", { stage: "needs-input" }, "decide"],
    ["awaiting-approval", { stage: "awaiting-approval" }, "decide"],
    ["backlog", { stage: "backlog" }, "queued"],
    ["checking", { stage: "checking" }, "queued"],
    ["on-hold", { stage: "on-hold" }, "on-hold"],
    ["planning", { stage: "planning" }, "planning"],
    ["developing", { stage: "developing" }, "developing"],
    ["reviewing while Agent Fleet runs the gates", { stage: "reviewing", isChecking: true }, "checking"],
    ["reviewing", { stage: "reviewing", isChecking: false }, "reviewing"],
    ["landing", { stage: "landing" }, "reviewing"],
    ["rejected", { stage: "rejected" }, "rejected"],
    ["closed by Agent Fleet", { stage: "not-needed", closure: makeClosure({ kind: "pull-request-merged", closedBy: "agent-fleet" }) }, "not-needed"],
    ["done elsewhere", { stage: "not-needed", closure: makeClosure({}) }, "not-needed"],
    ["failed and retryable", { stage: "failed", isRetryable: true }, "retrying", { rescuerActs: false }],
    ["failed with the rescuer on", { stage: "failed", steps }, "retrying"],
    ["failed with the rescuer off", { stage: "failed", steps }, "decide", { rescuerActs: false }],
    ["failed before it had steps", { stage: "failed" }, "decide"],
    ["given up by the rescuer", { stage: "failed", steps, rescueGaveUp: makeRescueGiveUp() }, "rescue-gave-up"],
    ["given up by the rescuer, which is now off", { stage: "failed", steps, rescueGaveUp: makeRescueGiveUp() }, "rescue-gave-up", { rescuerActs: false }],
    ["failed after rescues and waiting for the next one", { stage: "failed", steps, rescueAttempts: [{ at: EIGHT_DAYS_AGO, verdict: "retry", stoppedBecause: "x", reason: "y" }], rescueFailures: 2 }, "retrying"],
    ["failed and needing a person", { stage: "failed", steps, isRetryable: true, needsPerson: "Choose one" }, "decide"],
    ["failed because a person stopped it", { stage: "failed", steps, isRetryable: true, isStoppedByPerson: true }, "decide"],
    ["done with an open pull request", { stage: "done", landings: [makeLanding("open")] }, "waiting-merge"],
    ["done with an open pull request, as a feature with sub-tasks", { stage: "done", integrationBranch: "feat/whole", landings: [makeLanding("open")] }, "waiting-merge"],
    ["done and merged", { stage: "done", landings: [makeLanding("merged")] }, "done"],
    ["done and archived by hand with an open pull request", { stage: "done", archivedAt: EIGHT_DAYS_AGO, landings: [makeLanding("open")] }, "archived"],
    ["done eight days ago", { stage: "done", updatedAt: EIGHT_DAYS_AGO }, "archived"],
    ["done as part of a finished feature", { stage: "done", parentId: "f1" }, "archived", { others: [makeTask({ id: "f1", stage: "done" })] }],
    ["done as part of a feature that was done elsewhere", { stage: "done", parentId: "f1" }, "archived", { others: [makeTask({ id: "f1", stage: "not-needed", closure: makeClosure({}) })] }],
  ];

  it.each(cases)("puts a task that is %s in one known group", (_name, overrides, expected, options) => {
    const key = groupOf(overrides, options);

    expect(key).toBe(expected);
    expect(BOARD_GROUPS.filter((group) => group.key === key)).toHaveLength(1);
  });
});

describe("sortForGroup", () => {
  it("orders by priority, then by the oldest", () => {
    const tasks = [makeTask({ id: "late", createdAt: "2026-12-24T10:00:00.000Z" }), makeTask({ id: "early", createdAt: "2026-12-24T09:00:00.000Z" }), makeTask({ id: "urgent", priority: "P0" })];

    expect(sortForGroup(tasks, "priority").map((task) => task.id)).toEqual(["urgent", "early", "late"]);
  });

  it("orders by the latest change", () => {
    const tasks = [makeTask({ id: "older", updatedAt: "2026-12-24T09:00:00.000Z" }), makeTask({ id: "newer", updatedAt: "2026-12-24T10:00:00.000Z" })];

    expect(sortForGroup(tasks, "recent").map((task) => task.id)).toEqual(["newer", "older"]);
  });
});
