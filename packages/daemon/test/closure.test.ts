import type { Task, TaskClosure, TaskStage } from "@agent-fleet/shared";
import { canMarkDoneElsewhere } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { ClosureReferenceError, parseClosureReference } from "../src/closure-reference.ts";
import { pickTasksToStart } from "../src/task-scheduler.ts";
import { findBlockedTasks } from "../src/task-sweep.ts";

const FULL_HASH = "0123456789abcdef0123456789abcdef01234567";
const PULL_REQUEST = "https://github.com/owner/repository/pull/12";
const MARKABLE: Record<TaskStage, boolean> = {
  "on-hold": true,
  backlog: true,
  "needs-input": true,
  "awaiting-approval": true,
  failed: true,
  rejected: true,
  checking: false,
  planning: false,
  developing: false,
  reviewing: false,
  landing: false,
  done: false,
  "not-needed": false,
};

function taskWith(overrides: Partial<Task>): Task {
  return { id: "t1", title: "Sample", stage: "backlog", dependsOn: [], waitForMerge: false, stack: null, devRunIds: [], parentId: null, integrationBranch: null, isHeld: false, landings: [], priority: "P2", createdAt: "2026-12-24T08:00:00.000Z", ...overrides } as Task;
}

function closedAs(kind: TaskClosure["kind"]): Task {
  const closedBy = kind === "done-elsewhere" ? "app-user" : "agent-fleet";
  return taskWith({ id: "first", title: "First", stage: "not-needed", closure: { kind, closedBy, reference: { kind: "pull-request", url: PULL_REQUEST }, at: "2026-12-24T09:00:00.000Z" } });
}

describe("parseClosureReference", () => {
  it("reads one commit in lower case, or one pull request link", () => {
    expect(parseClosureReference({ commit: ` ${FULL_HASH.toUpperCase()} ` })).toEqual({ kind: "commit", commit: FULL_HASH });
    expect(parseClosureReference({ commit: "", pullRequest: ` ${PULL_REQUEST} ` })).toEqual({ kind: "pull-request", url: PULL_REQUEST });
  });

  it.each([
    ["nothing", {}],
    ["only spaces", { commit: "  ", pullRequest: null }],
    ["both", { commit: FULL_HASH, pullRequest: PULL_REQUEST }],
    ["a hash that is too short", { commit: "abc123" }],
    ["a hash that is too long", { commit: `${FULL_HASH}0` }],
    ["a command option as a commit", { commit: "--upload-pack=x" }],
    ["a branch name", { commit: "main" }],
    ["a bare pull request number", { pullRequest: "12" }],
    ["a command option as a pull request", { pullRequest: "--web" }],
    ["a link that is not https", { pullRequest: "http://github.com/owner/repository/pull/12" }],
    ["a link without a number", { pullRequest: "https://github.com/owner/repository/pulls" }],
  ])("refuses %s", (_name, input) => {
    expect(() => parseClosureReference(input)).toThrow(ClosureReferenceError);
  });
});

describe("canMarkDoneElsewhere", () => {
  it.each(Object.entries(MARKABLE) as [TaskStage, boolean][])("answers for %s: %s", (stage, expected) => {
    expect(canMarkDoneElsewhere(stage)).toBe(expected);
  });
});

describe("tasks that depend on a closed task", () => {
  const dependent = taskWith({ id: "second", title: "Second", dependsOn: ["first"] });

  it("start after it was done elsewhere, and are not reported as blocked", () => {
    const tasks = [closedAs("done-elsewhere"), dependent];

    expect(pickTasksToStart(tasks, 5)).toEqual([dependent]);
    expect(findBlockedTasks(tasks)).toEqual([]);
  });

  it.each(["pull-request-merged", "pull-request-closed", "replaced"] as const)("wait and are reported as blocked after Agent Fleet closed it: %s", (kind) => {
    const tasks = [closedAs(kind), dependent];

    expect(pickTasksToStart(tasks, 5)).toEqual([]);
    expect(findBlockedTasks(tasks)).toEqual([{ taskId: "second", title: "Second", note: 'Waits for "First" (not-needed)' }]);
  });
});
