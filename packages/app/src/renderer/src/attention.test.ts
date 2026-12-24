import type { LandingPullRequest, PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { attentionItemsOf, planAnnouncements } from "./attention";
import { groupKeyOf, type BoardContext, type GroupKey } from "./board-groups";
import { collectPullRequestData, openPullRequestsOf, setupTargetsOf } from "./board-pull-requests";
import { makeLanding, makeTask, SAMPLE_NOW } from "./sample-task";

const URL = "https://example.invalid/pull/1";
const SETUP = "[before-merge] Thêm khoá vào server";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const worker: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: CHECKED_AT, activeReviews: [], isRunning: false };

function makeReview(overrides: Partial<PullRequestReview> = {}): PullRequestReview {
  return { id: "p1#1", projectId: "p1", repository: "shop", number: 1, title: "Sample", url: URL, baseRef: "main", headRef: "feat/sample", headSha: "a", isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: "a", reviewRunId: null, reviewVerdict: "clear", reviewSummary: null, reviewPath: null, reviewError: null, decision: "would-merge", reasons: [], checkedAt: CHECKED_AT, fixRequestedSha: null, ...overrides };
}

function makeFacts(overrides: Partial<LandingPullRequest> = {}): LandingPullRequest {
  return { setupTodos: [], isDraft: false, mergeable: "MERGEABLE", checks: "passing", failingChecks: [], checkedAt: CHECKED_AT, ...overrides };
}

interface Situation {
  review?: PullRequestReview | null;
  facts?: LandingPullRequest;
  workerOverrides?: Partial<WorkerInfo>;
  fixTask?: Partial<Task>;
}

function boardOf(tasks: readonly Task[], { review = makeReview(), workerOverrides = {} }: Situation): BoardContext {
  return { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: false, pullRequests: collectPullRequestData(tasks, review ? [review] : [], { ...worker, ...workerOverrides }) };
}

function doneTaskIn(situation: Situation): { task: Task; board: BoardContext } {
  const landing = { ...makeLanding("open"), openedAt: "2026-12-24T11:29:00.000Z", pullRequest: situation.facts ?? null };
  const task = makeTask({ id: "done", title: "Trang bản đồ", stage: "done", landings: [landing] });
  const fix = situation.fixTask ? [makeTask({ id: "fix", title: "Sửa CI", fixesPullRequest: { url: URL, branch: "feat/sample", mergeBase: null }, ...situation.fixTask })] : [];
  return { task, board: boardOf([task, ...fix], situation) };
}

describe("the group of a finished task with an open pull request", () => {
  const failing: Partial<PullRequestReview> = { decision: "blocked", checks: "failing", failingChecks: ["unit"], reasons: ["CI failing: unit"] };
  const cases: [string, Situation, GroupKey][] = [
    ["has setup left", { review: makeReview({ manualChecks: [SETUP], decision: "needs-human" }) }, "setup"],
    ["has setup left while CI fails", { review: makeReview({ ...failing, manualChecks: [SETUP] }) }, "setup"],
    ["has setup left that an agent reported done", { review: makeReview({ manualChecks: [SETUP], manualChecksDone: [SETUP] }) }, "setup"],
    ["has setup left in a repository the worker does not cover", { review: null, facts: makeFacts({ setupTodos: [SETUP] }), workerOverrides: { projectIds: [] } }, "setup"],
    ["is outside the worker", { review: null, workerOverrides: { projectIds: [] } }, "pull-request"],
    ["waits while the worker is off", { workerOverrides: { isEnabled: false } }, "pull-request"],
    ["waits while the worker is in shadow mode", { workerOverrides: { mode: "shadow" } }, "pull-request"],
    ["has criteria that are not proven", { review: makeReview({ decision: "needs-human", reasons: ["A criterion is not proven"] }) }, "pull-request"],
    ["fails CI and no agent can fix it", { review: makeReview({ ...failing, fixRequestedSha: "a" }) }, "pull-request"],
    ["fails CI and its fix task waits for a person", { review: makeReview(failing), fixTask: { stage: "awaiting-approval" } }, "pull-request"],
    ["fails CI and gets a fix task at the next check", { review: makeReview(failing) }, "waiting-merge"],
    ["fails CI while a task fixes it", { review: makeReview({ ...failing, fixRequestedSha: "a" }), fixTask: { stage: "developing" } }, "waiting-merge"],
    ["waits for CI", { review: makeReview({ decision: "waiting", checks: "pending", reasons: ["CI is still running"] }) }, "waiting-merge"],
    ["is being reviewed", { review: makeReview({ decision: "reviewing" }) }, "waiting-merge"],
    ["merges at the next check", {}, "waiting-merge"],
    ["was just opened", { review: null }, "waiting-merge"],
  ];

  it.each(cases)("is right when it %s", (_name, situation, expected) => {
    const { task, board } = doneTaskIn(situation);

    expect(groupKeyOf(task, board)).toBe(expected);
  });

  it("stays archived when a person archived it", () => {
    const { task, board } = doneTaskIn({ review: makeReview({ manualChecks: [SETUP] }) });

    expect(groupKeyOf({ ...task, archivedAt: CHECKED_AT }, board)).toBe("archived");
  });
});

describe("setupTargetsOf", () => {
  it("lists what to confirm exactly as the pull request writes it", () => {
    const { task, board } = doneTaskIn({ review: makeReview({ manualChecks: [SETUP] }) });

    expect(setupTargetsOf(openPullRequestsOf(task, board.pullRequests!, false))).toEqual([{ url: URL, number: "1", items: [SETUP] }]);
  });
});

describe("attentionItemsOf", () => {
  it("lists a task once, not its pull request again", () => {
    const { task, board } = doneTaskIn({ review: makeReview({ manualChecks: [SETUP] }) });

    const items = attentionItemsOf([task], board);

    expect(items).toEqual([{ key: "task:done", taskId: "done", title: "Trang bản đồ", action: "Do this, then confirm it: Thêm khoá vào server" }]);
  });

  it("lists a pull request that needs a person and has no task", () => {
    const board = boardOf([], { review: makeReview({ manualChecks: [SETUP] }) });

    expect(attentionItemsOf([], board).map(({ key, taskId }) => [key, taskId])).toEqual([[`pull-request:${URL}`, null]]);
  });

  it("leaves out a pull request that only waits", () => {
    expect(attentionItemsOf([], boardOf([], {}))).toEqual([]);
  });
});

describe("planAnnouncements", () => {
  const item = { key: "task:a", taskId: "a", title: "A", action: "Do it" };

  it("announces nothing the first time but remembers what is there", () => {
    expect(planAnnouncements([item], null)).toEqual({ toAnnounce: [], announcedKeys: ["task:a"] });
  });

  it("announces only what is new", () => {
    const added = { ...item, key: "task:b" };

    expect(planAnnouncements([item, added], ["task:a"])).toEqual({ toAnnounce: [added], announcedKeys: ["task:a", "task:b"] });
  });

  it("announces an item again after it left and came back", () => {
    const { announcedKeys } = planAnnouncements([], ["task:a"]);

    expect(planAnnouncements([item], announcedKeys).toAnnounce).toEqual([item]);
  });
});
