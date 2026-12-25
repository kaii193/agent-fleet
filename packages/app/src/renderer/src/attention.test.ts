import type { LandingPullRequest, PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { announcementsOf, attentionItemsOf, planAnnouncements, settlingKeysOf, type AttentionItem } from "./attention";
import { groupKeyOf, type BoardContext, type GroupKey } from "./board-groups";
import { collectPullRequestData, openPullRequestsOf, setupTargetsOf } from "./board-pull-requests";
import { makeLanding, makeRescueGiveUp, makeTask, SAMPLE_NOW } from "./sample-task";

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

    expect(items).toEqual([{ key: "task:done", taskId: "done", title: "Trang bản đồ", action: "Do this, then confirm it: Thêm khoá vào server", pullRequestUrls: [URL], isCoveredByFixTask: false }]);
  });

  it("lists a pull request that needs a person and has no task", () => {
    const board = boardOf([], { review: makeReview({ manualChecks: [SETUP] }) });

    expect(attentionItemsOf([], board).map(({ key, taskId }) => [key, taskId])).toEqual([[`pull-request:${URL}`, null]]);
  });

  it("lists the open pull request of a task that is no longer needed", () => {
    const situation = { review: makeReview({ manualChecks: [SETUP] }) };
    const closed: Task = { ...doneTaskIn(situation).task, stage: "not-needed" };

    expect(attentionItemsOf([closed], boardOf([closed], situation)).map(({ key }) => key)).toEqual([`pull-request:${URL}`]);
  });

  it("leaves out a pull request that only waits", () => {
    expect(attentionItemsOf([], boardOf([], {}))).toEqual([]);
  });
});

describe("planAnnouncements", () => {
  const item: AttentionItem = { key: "task:a", taskId: "a", title: "A", action: "Do it", pullRequestUrls: [], isCoveredByFixTask: false };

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

  it("stays silent when a pull request the worker announced gets a task", () => {
    const situation = { review: makeReview({ manualChecks: [SETUP] }) };
    const alone = boardOf([], situation);
    const { announcedKeys } = planAnnouncements(attentionItemsOf([], alone), []);
    const { task, board } = doneTaskIn(situation);

    const linked = planAnnouncements(attentionItemsOf([task], board), announcedKeys);

    expect(announcedKeys).toEqual([`pull-request:${URL}`]);
    expect(linked).toEqual({ toAnnounce: [], announcedKeys: ["task:done", `pull-request:${URL}`] });
  });

  it("remembers a pull request while its task is still landing", () => {
    const situation = { review: makeReview({ manualChecks: [SETUP] }) };
    const { task } = doneTaskIn(situation);
    const landing: Task = { ...task, stage: "landing" };
    const board = boardOf([landing], situation);

    const plan = planAnnouncements(attentionItemsOf([landing], board), [`pull-request:${URL}`, "task:done"], settlingKeysOf([landing], board));

    expect(plan).toEqual({ toAnnounce: [], announcedKeys: [`pull-request:${URL}`] });
  });

  it("announces two tasks that share one pull request once", () => {
    const situation = { review: makeReview({ manualChecks: [SETUP] }) };
    const { task } = doneTaskIn(situation);
    const twin = { ...task, id: "twin" };

    const { toAnnounce } = planAnnouncements(attentionItemsOf([task, twin], boardOf([task, twin], situation)), []);

    expect(toAnnounce.map(({ key }) => key)).toEqual(["task:done"]);
  });

  it("announces only the fix task when that task waits for a person", () => {
    const review = makeReview({ decision: "blocked", checks: "failing", failingChecks: ["unit"], reasons: ["CI failing: unit"] });
    const fix = makeTask({ id: "fix", title: "Sửa CI", stage: "awaiting-approval", fixesPullRequest: { url: URL, branch: "feat/sample", mergeBase: null } });
    const { task } = doneTaskIn({ review });
    const tasks = [task, fix];

    const withTask = planAnnouncements(attentionItemsOf(tasks, boardOf(tasks, { review })), []);
    const withoutTask = planAnnouncements(attentionItemsOf([fix], boardOf([fix], { review })), []);

    expect(withTask.toAnnounce.map(({ key }) => key)).toEqual(["task:fix"]);
    expect(withoutTask.toAnnounce.map(({ key }) => key)).toEqual(["task:fix"]);
  });

  it("announces a reopened task that fixes its own pull request", () => {
    const review = makeReview({ decision: "needs-human", reasons: ["A criterion is not proven"] });
    const { task } = doneTaskIn({ review });
    const reopened: Task = { ...task, fixesPullRequest: { url: URL, branch: "feat/sample", mergeBase: null } };

    const { toAnnounce } = planAnnouncements(attentionItemsOf([reopened], boardOf([reopened], { review })), []);

    expect(toAnnounce.map(({ key }) => key)).toEqual(["task:done"]);
  });

  it("does not announce again after GitHub worked out mergeability once more", () => {
    const needsPerson = { review: makeReview({ decision: "needs-human", reasons: ["A criterion is not proven"] }) };
    const recomputing = { review: makeReview({ mergeable: "UNKNOWN", decision: "waiting" }) };
    const { task, board } = doneTaskIn(needsPerson);
    const first = planAnnouncements(attentionItemsOf([task], board), []);
    const unknownBoard = boardOf([task], recomputing);

    const during = planAnnouncements(attentionItemsOf([task], unknownBoard), first.announcedKeys, settlingKeysOf([task], unknownBoard));
    const after = planAnnouncements(attentionItemsOf([task], board), during.announcedKeys, settlingKeysOf([task], board));

    expect(first.toAnnounce).toHaveLength(1);
    expect(during.toAnnounce).toEqual([]);
    expect(after.toAnnounce).toEqual([]);
  });

  it("announces a reopened task that asks a question while GitHub works out mergeability", () => {
    const { task, board } = doneTaskIn({ review: makeReview({ decision: "needs-human", reasons: ["A criterion is not proven"] }) });
    const first = planAnnouncements(attentionItemsOf([task], board), []);
    const planWhileRecomputing = (reopened: Task, announced: readonly string[]) => {
      const recomputing = boardOf([reopened], { review: makeReview({ mergeable: "UNKNOWN", decision: "waiting" }) });
      return planAnnouncements(attentionItemsOf([reopened], recomputing), announced, settlingKeysOf([reopened], recomputing));
    };

    const developing = planWhileRecomputing({ ...task, stage: "developing" }, first.announcedKeys);
    const asking = planWhileRecomputing({ ...task, stage: "needs-input" }, developing.announcedKeys);

    expect(first.toAnnounce).toHaveLength(1);
    expect(developing).toEqual({ toAnnounce: [], announcedKeys: [`pull-request:${URL}`] });
    expect(asking.toAnnounce.map(({ key }) => key)).toEqual(["task:done"]);
  });

  it("announces a task the rescue worker gave up on, though its pull request was announced before", () => {
    const situation = { review: makeReview({ manualChecks: [SETUP] }) };
    const { task } = doneTaskIn(situation);
    const stopped: Task = { ...task, stage: "failed", rescueGaveUp: makeRescueGiveUp() };
    const board = boardOf([stopped], situation);

    const { toAnnounce } = planAnnouncements(attentionItemsOf([stopped], board), [`pull-request:${URL}`]);

    expect(groupKeyOf(stopped, board)).toBe("rescue-gave-up");
    expect(toAnnounce.map(({ key }) => key)).toEqual(["task:done"]);
  });

  it("reads a list saved before pull requests had their own keys", () => {
    const { task, board } = doneTaskIn({ review: makeReview({ manualChecks: [SETUP] }) });

    expect(planAnnouncements(attentionItemsOf([task], board), ["task:done"])).toEqual({ toAnnounce: [], announcedKeys: ["task:done", `pull-request:${URL}`] });
  });
});

describe("announcementsOf", () => {
  const itemsNamed = (...titles: string[]): AttentionItem[] => titles.map((title) => ({ key: `task:${title}`, taskId: title, title, action: `Do ${title}`, pullRequestUrls: [], isCoveredByFixTask: false }));

  it("shows one or two items on their own", () => {
    expect(announcementsOf(itemsNamed("A", "B")).map(({ title, body }) => [title, body])).toEqual([["Needs you: A", "Do A"], ["Needs you: B", "Do B"]]);
  });

  it("groups three items and says how many", () => {
    expect(announcementsOf(itemsNamed("A", "B", "C")).map(({ title, body, items }) => [title, body, items.length])).toEqual([["3 things need you", "A · B · C", 3]]);
  });

  it("names the first three of a larger group", () => {
    expect(announcementsOf(itemsNamed("A", "B", "C", "D", "E")).map(({ body }) => body)).toEqual(["A · B · C and 2 more"]);
  });

  it("shows nothing when nothing is new", () => {
    expect(announcementsOf([])).toEqual([]);
  });
});
