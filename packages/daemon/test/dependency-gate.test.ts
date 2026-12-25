import type { Task, TaskLanding, TaskStack } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { dependencyGateOf, mergedWorkToCheck, type DependencyContext } from "../src/dependency-gate.ts";
import { pickTasksToStart } from "../src/task-scheduler.ts";

const urlOf = (id: string) => `https://example.invalid/pull/${id}`;
const landing = (id: string, state: TaskLanding["state"] = "open", overrides: Partial<TaskLanding> = {}): TaskLanding => ({ projectId: "p1", branch: `feat/${id}`, prUrl: urlOf(id), autoMerge: false, state, note: null, ...overrides });
const stackOn = (id: string, overrides: Partial<TaskStack> = {}): TaskStack => ({ taskId: id, prUrl: urlOf(id), branch: `feat/${id}`, head: null, closedAt: null, ...overrides });
const makeTask = (overrides: Partial<Task>): Task =>
  ({ homeProjectId: "p1", title: "Sample", stage: "backlog", dependsOn: [], waitForMerge: false, stack: null, parentId: null, integrationBranch: null, isHeld: false, landings: [], devRunIds: [], ledger: [], passedSteps: [], stopKind: null, reviewVerdict: null, targetBranch: null, priority: "P2", createdAt: "2026-12-24T08:00:00.000Z", ...overrides }) as Task;
const finished = (id: string, overrides: Partial<Task> = {}) => makeTask({ id, stage: "done", landings: [landing(id)], ...overrides });
const dependent = (dependsOn: string[], overrides: Partial<Task> = {}) => makeTask({ id: "t", isChecked: true, dependsOn, ...overrides });
const context: DependencyContext = { targetBranchOf: (task) => task.targetBranch ?? "main", opensPullRequest: (task) => task.homeProjectId !== "local", isDraft: (landing) => landing.pullRequest?.isDraft ?? false, holdsMergedWork: () => false };
const gate = (task: Task, ...others: Task[]) => dependencyGateOf(task, new Map([task, ...others].map((entry) => [entry.id, entry])), context);

describe("dependencyGateOf", () => {
  it("starts from the branch of a finished task whose pull request is open", () => {
    expect(gate(dependent(["d"]), finished("d"))).toEqual({ ready: true, stack: stackOn("d"), wait: null });
    expect(pickTasksToStart([finished("d"), dependent(["d"])], 3).map((task) => task.id)).toEqual(["t"]);
  });

  it("counts a finished task that GitHub merges by itself as finished", () => {
    expect(gate(dependent(["d"]), finished("d", { stage: "landing", landings: [landing("d", "open", { autoMerge: true })] })).ready).toBe(true);
    expect(gate(dependent(["d"]), finished("d", { stage: "landing" })).ready).toBe(false);
  });

  it("starts from the target branch once everything is merged", () => {
    expect(gate(dependent(["d"]), finished("d", { landings: [landing("d", "merged")] }))).toEqual({ ready: true, stack: null, wait: null });
    expect(gate(dependent(["d"], { stack: stackOn("d") }), finished("d", { landings: [landing("d", "merged")] })).stack).toBeNull();
  });

  it("starts from the target branch after a pull request of another repository did the earlier work, and still waits for an unmerged one of its own", () => {
    const doneInAnotherRepository = makeTask({ id: "d", stage: "not-needed", closure: { kind: "done-elsewhere", closedBy: "app-user", reference: { kind: "pull-request", url: "https://example.invalid/billing/pull/7" }, at: "2026-12-24T09:00:00.000Z" } });

    expect(gate(dependent(["d"]), doneInAnotherRepository)).toEqual({ ready: true, stack: null, wait: null });
    expect(gate(dependent(["d"], { waitForMerge: true }), finished("d")).ready).toBe(false);
  });

  it.each<[string, Partial<Task>, Partial<Task>, string]>([
    ["the task asks for it", { waitForMerge: true }, {}, "merged version"],
    ["it is a sub-task", { parentId: "parent" }, {}, "sub-task"],
    ["it is a parent task", { integrationBranch: "feat/all" }, {}, "parent task"],
    ["it fixes a pull request", { fixesPullRequest: { url: urlOf("x"), branch: "x" } }, {}, "existing pull request"],
    ["it started from another branch", { devRunIds: ["r1"] }, {}, "already started"],
    ["the earlier task is in another repository", {}, { homeProjectId: "p2", landings: [landing("d", "open", { projectId: "p2" })] }, "another repository"],
    ["the target branches differ", {}, { targetBranch: "dev" }, "main and dev"],
    ["the earlier task has two open pull requests", {}, { landings: [landing("d"), landing("e", "open", { projectId: "p2" })] }, "more than one"],
  ])("waits for a merge when %s", (_name, overrides, earlier, reason) => {
    const result = gate(dependent(["d"], overrides), finished("d", earlier));

    expect(result.ready).toBe(false);
    expect(result.wait).toMatchObject({ finish: [], merge: ["d"] });
    expect(result.wait?.reason).toContain(reason);
  });

  it.each<[string, Partial<Task>]>([
    ["still works", { stage: "developing", landings: [] }],
    ["stopped", { stage: "failed", landings: [] }],
    ["was closed", { stage: "failed", landings: [landing("d", "closed")] }],
    ["opened only a draft", { landings: [landing("d", "open", { pullRequest: { setupTodos: [], isDraft: true, mergeable: "UNKNOWN", checks: "none", failingChecks: [], checkedAt: "2026-12-24T00:00:00.000Z" } })] }],
    ["ran out of budget", { stopKind: "budget" }],
    ["was passed by a person", { passedSteps: ["Passed"] }],
    ["has a blocking review", { reviewVerdict: "blocking" }],
  ])("waits for the earlier task to finish when it %s", (_name, earlier) => {
    expect(gate(dependent(["d"]), finished("d", earlier))).toEqual({ ready: false, stack: null, wait: { finish: ["d"], merge: [], reason: null } });
  });

  it("waits for a merge of two finished branches that are not one chain, and stacks on the top of one that is", () => {
    const separate = gate(dependent(["a", "b"]), finished("a"), finished("b"));
    const chained = gate(dependent(["a", "b"]), finished("a"), finished("b", { stack: stackOn("a") }));

    expect(separate.wait).toEqual({ finish: [], merge: ["a", "b"], reason: "their branches are not one chain" });
    expect(chained).toEqual({ ready: true, stack: stackOn("b"), wait: null });
  });

  it("waits when the open branch may lack the work of another task that is already merged", () => {
    const others = [finished("a", { landings: [landing("a", "merged")] }), finished("b")];

    expect(gate(dependent(["a", "b"]), ...others)).toEqual({ ready: false, stack: null, wait: { finish: [], merge: ["b"], reason: "their branches are not one chain" } });
  });

  it("waits when the merged work was done elsewhere and the open branch may lack it", () => {
    const elsewhere = makeTask({ id: "a", stage: "not-needed", closure: { kind: "done-elsewhere", reference: { kind: "commit", commit: "abc" }, closedBy: "app-user", at: "2026-12-24T00:00:00.000Z" } });

    expect(gate(dependent(["a", "b"]), elsewhere, finished("b")).wait?.merge).toEqual(["b"]);
  });

  it.each<[string, Partial<Task>, Partial<Task>]>([
    ["the open task came after the merged one", {}, { dependsOn: ["a"] }],
    ["the merged work is in another repository", { homeProjectId: "p2", landings: [landing("a", "merged", { projectId: "p2" })] }, {}],
    ["the merged work went into another target branch", { targetBranch: "dev" }, {}],
    ["the merged task changed nothing", { landings: [landing("a", "local", { prUrl: null })] }, {}],
  ])("starts on the open branch when %s", (_name, merged, open) => {
    const others = [finished("a", { landings: [landing("a", "merged")], ...merged }), finished("b", open)];

    expect(gate(dependent(["a", "b"]), ...others)).toEqual({ ready: true, stack: stackOn("b"), wait: null });
  });

  it("asks git about the merged work and starts once the open branch is known to hold it", () => {
    const tasks = [dependent(["a", "b"]), finished("a", { landings: [landing("a", "merged")] }), finished("b")] as const;
    const tasksById = new Map(tasks.map((task) => [task.id, task]));

    expect(mergedWorkToCheck(tasks[0], tasksById, context)).toEqual([{ base: stackOn("b"), earlier: tasks[1] }]);
    expect(dependencyGateOf(tasks[0], tasksById, { ...context, holdsMergedWork: () => true }).stack).toEqual(stackOn("b"));
  });

  it("names only the unfinished task when finishing it completes the chain", () => {
    expect(gate(dependent(["a", "b"]), finished("a"), makeTask({ id: "b", stage: "developing", dependsOn: ["a"] })).wait).toEqual({ finish: ["b"], merge: [], reason: null });
    expect(gate(dependent(["a", "b"]), finished("a"), makeTask({ id: "b", stage: "developing" })).wait).toMatchObject({ finish: ["b"], merge: ["a"] });
  });

  it("keeps going on the stack it started from, unless that pull request was closed", () => {
    const started = { devRunIds: ["r1"], stack: stackOn("b", { head: "abc" }) };
    const chain = [finished("a"), finished("b", { stack: stackOn("a"), stage: "developing" })] as const;

    expect(gate(dependent(["a", "b"], started), ...chain)).toEqual({ ready: true, stack: started.stack, wait: null });
    expect(gate(dependent(["b"], { ...started, stack: stackOn("b", { closedAt: "2026-12-24T00:00:00.000Z" }) }), ...chain).ready).toBe(false);
  });

  it("follows work merged into another open branch instead of calling it merged", () => {
    const mergedIntoA = finished("b", { stack: stackOn("a"), landings: [landing("b", "merged")] });

    expect(gate(dependent(["b"]), finished("a"), mergedIntoA).stack).toEqual(stackOn("a"));
  });

  it("waits for sub-tasks to finish, never for their merge", () => {
    const part = makeTask({ id: "part", parentId: "t", stage: "developing" });

    expect(gate(dependent(["part"], { integrationBranch: "feat/all" }), part).wait).toEqual({ finish: ["part"], merge: [], reason: null });
    expect(gate(dependent(["part"], { parentId: "p" }), { ...part, parentId: "p" }).wait).toEqual({ finish: ["part"], merge: [], reason: null });
  });

  it("stays closed for a dependency that was deleted", () => {
    expect(gate(dependent(["gone"])).wait).toMatchObject({ finish: ["gone"] });
  });
});
