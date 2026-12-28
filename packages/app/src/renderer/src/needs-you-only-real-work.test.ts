import type { LandingPullRequest, PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { suspectTodoOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { attentionItemsOf } from "./attention";
import { BOARD_COLUMNS, groupKeyOf, isNeedsYouGroup, pullRequestsOf, type BoardContext, type GroupKey } from "./board-groups";
import { collectPullRequestData, setupTargetsOf } from "./board-pull-requests";
import { changedFilesOf } from "./changed-files";
import { makeClosure, makeLanding, makeTask, SAMPLE_NOW } from "./sample-task";
import { endReasonOf, personActionOf } from "./task-detail-model";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const OLD_TEST = suspectTodoOf("shop: `test/cart.test.ts` (existing test changed)");
const OTHER_OLD_TEST = suspectTodoOf("shop: `test/price.test.ts` (existing test changed)");
const DELETED_TEST = suspectTodoOf("shop: `test/cart.test.ts` (existing test deleted)");
const ADD_KEY = "[before-merge] Thêm khoá MAP_API_KEY vào .env của server staging";
const GIVE_ACCESS = "[before-merge] Cấp quyền đọc bucket cho tài khoản của server";
const WORKER: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: CHECKED_AT, activeReviews: [], isRunning: false };

const CI_RUNS: Partial<PullRequestReview> = { decision: "waiting", checks: "pending", reviewedSha: null, reviewVerdict: null };
const REVIEW_RUNS: Partial<PullRequestReview> = { decision: "reviewing", reviewedSha: "a", reviewVerdict: null, reviewRunId: "run-1" };
const REVIEW_NOT_STARTED: Partial<PullRequestReview> = { decision: "reviewing", reviewedSha: null, reviewVerdict: null };
const CI_FAILS: Partial<PullRequestReview> = { decision: "blocked", checks: "failing", failingChecks: ["unit"], reviewedSha: null, reviewVerdict: null, reasons: ["CI failing: unit"] };
const CONFLICTS: Partial<PullRequestReview> = { decision: "blocked", mergeable: "CONFLICTING", reviewedSha: null, reviewVerdict: null, reasons: ["Conflicts with main"] };
const REVIEW_BLOCKS: Partial<PullRequestReview> = { decision: "blocked", reviewVerdict: "blocking", reasons: ["Review: one defect"] };

interface Situation {
  review: Partial<PullRequestReview>;
  boxes?: string[];
  fix?: Partial<Task>;
  facts?: LandingPullRequest;
  worker?: Partial<WorkerInfo>;
}

function reviewWith(changes: Partial<PullRequestReview>): PullRequestReview {
  return { id: "p1#1", projectId: "p1", repository: "shop", number: 1, title: "Sample", url: URL, baseRef: "main", headRef: "feat/sample", headSha: "a", isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: "a", reviewRunId: null, reviewVerdict: "clear", reviewSummary: null, reviewPath: null, reviewError: null, decision: "needs-human", reasons: [], checkedAt: CHECKED_AT, fixRequestedSha: null, ...changes };
}

function openBoard({ review, boxes = [], fix, facts, worker = {} }: Situation) {
  const done = makeTask({ id: "done", stage: "done", landings: [{ ...makeLanding("open"), agentHead: "a", openedAt: "2026-12-24T11:29:00.000Z", pullRequest: facts ?? null }] });
  const fixes = fix ? [makeTask({ id: "fix", title: "Fix CI", fixesPullRequest: { url: URL, branch: "feat/sample", mergeBase: null }, ...fix })] : [];
  const tasks = [done, ...fixes];
  const known = reviewWith({ manualChecks: boxes, ...(fix ? { fixTaskIds: ["fix"], fixRequestedSha: "a" } : {}), ...review });
  const board: BoardContext = { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: true, pullRequests: collectPullRequestData(tasks, [known], { ...WORKER, ...worker }) };
  const groupOf = (id: string): GroupKey => groupKeyOf(tasks.find((task) => task.id === id) ?? done, board);
  return { group: groupOf("done"), fixGroup: () => groupOf("fix"), itemsToConfirm: setupTargetsOf(pullRequestsOf(done, board)).flatMap(({ items }) => items), personAction: personActionOf(done, board), endReason: endReasonOf(done, board), filesToLookAt: changedFilesOf(done, pullRequestsOf(done, board)).map(({ action, path }) => `${action}: ${path}`), needsYou: attentionItemsOf(tasks, board).map(({ taskId }) => taskId) };
}

const columnOf = (group: GroupKey) => BOARD_COLUMNS.find(({ groups }) => groups.some(({ key }) => key === group))?.key;

describe("a pull request that changed only existing tests", () => {
  it.each<[string, Situation, GroupKey]>([
    ["CI is still running", { review: CI_RUNS }, "waiting-merge"],
    ["the agent review is still to start", { review: REVIEW_NOT_STARTED }, "waiting-merge"],
    ["the agent review is running", { review: REVIEW_RUNS }, "waiting-merge"],
    ["CI fails and a task fixes it", { review: CI_FAILS, fix: { stage: "developing" } }, "waiting-fix"],
    ["the review blocks it and a task fixes it", { review: REVIEW_BLOCKS, fix: { stage: "developing" } }, "waiting-fix"],
    ["CI runs again while a fix task still works", { review: CI_RUNS, fix: { stage: "developing" } }, "waiting-fix"],
  ])("asks nothing of a person while %s", (_when, situation, expected) => {
    const { group, itemsToConfirm, needsYou, personAction } = openBoard({ boxes: [OLD_TEST], ...situation });

    expect(group).toBe(expected);
    expect(itemsToConfirm).toEqual([]);
    expect(personAction).toBeNull();
    expect(needsYou).toEqual([]);
  });

  it("goes to Needs you when the review ended and left one file open, naming only that file", () => {
    const { group, itemsToConfirm, needsYou } = openBoard({ review: { manualChecksDone: [OLD_TEST] }, boxes: [OLD_TEST, OTHER_OLD_TEST] });

    expect(group).toBe("setup");
    expect(itemsToConfirm).toEqual([OTHER_OLD_TEST]);
    expect(needsYou).toEqual(["done"]);
  });

  it("waits for its merge once the review confirmed every file", () => {
    expect(openBoard({ review: { decision: "would-merge", manualChecksDone: [OLD_TEST] }, boxes: [OLD_TEST] }).group).toBe("waiting-merge");
  });

  it("does not come back when GitHub is read again after the review confirmed that same commit", () => {
    const facts: LandingPullRequest = { setupTodos: [OLD_TEST], isDraft: false, mergeable: "MERGEABLE", checks: "passing", failingChecks: [], checkedAt: "2026-12-24T11:45:00.000Z" };

    expect(openBoard({ review: { decision: "would-merge", manualChecksDone: [OLD_TEST] }, boxes: [OLD_TEST], facts }).group).toBe("waiting-merge");
  });

  it("still shows at once when no agent review will look at it", () => {
    for (const worker of [{ isEnabled: false }, { projectIds: [] }]) expect(openBoard({ review: CI_RUNS, boxes: [OLD_TEST], worker })).toMatchObject({ group: "setup", itemsToConfirm: [OLD_TEST] });
  });

  it("still shows a deleted test at once, because no agent may confirm it", () => {
    expect(openBoard({ review: CI_RUNS, boxes: [DELETED_TEST] })).toMatchObject({ group: "setup", itemsToConfirm: [DELETED_TEST] });
  });
});

describe("a file a fix task changed after the task ended", () => {
  const DELETED_LATER = { sha: "a", baseRef: "main", lines: ["shop: `test/price.test.ts` (existing test deleted)"] };

  it("is named among the files a person looks at", () => {
    const { filesToLookAt, group } = openBoard({ review: { headChanges: DELETED_LATER, reasons: ["PR xoá 1 file test cũ", "Cần bạn xem rồi merge"] } });

    expect(group).toBe("pull-request");
    expect(filesToLookAt).toEqual(["xoá file test cũ: test/price.test.ts"]);
  });

  it("is not named once the pull request moved to another commit", () => {
    expect(openBoard({ review: { headChanges: { ...DELETED_LATER, sha: "older" } } }).filesToLookAt).toEqual([]);
  });
});

describe("real setup", () => {
  it.each<[string, Situation]>([
    ["CI runs", { review: CI_RUNS }],
    ["the agent review runs", { review: REVIEW_RUNS }],
    ["a task fixes its CI", { review: CI_FAILS, fix: { stage: "developing" } }],
  ])("is in Needs you with its button while %s", (_when, situation) => {
    const { group, itemsToConfirm, needsYou } = openBoard({ boxes: [ADD_KEY, GIVE_ACCESS], ...situation });

    expect(group).toBe("setup");
    expect(itemsToConfirm).toEqual([ADD_KEY, GIVE_ACCESS]);
    expect(needsYou).toEqual(["done"]);
  });

  it("is the only thing to confirm while the review of a changed test still runs", () => {
    expect(openBoard({ review: REVIEW_RUNS, boxes: [ADD_KEY, OLD_TEST] })).toMatchObject({ group: "setup", itemsToConfirm: [ADD_KEY] });
  });
});

describe("a manual section that says there is nothing to do", () => {
  it.each(["Không có.", "Không có", "Không", "không.", "None", "- None", "N/A", "n/a.", "**Không có.**", "[before-merge] Không có việc gì."])("is no work for a person when it says %j", (text) => {
    expect(openBoard({ review: { decision: "would-merge" }, boxes: [text] })).toMatchObject({ group: "waiting-merge", itemsToConfirm: [], needsYou: [] });
  });

  it.each(["Không có khoá MAP_API_KEY trên server staging, cần thêm", "None of the staging servers has the key; add it"])("is still work when it says %j", (text) => {
    expect(openBoard({ review: CI_RUNS, boxes: [text] })).toMatchObject({ group: "setup", itemsToConfirm: [text] });
  });
});

describe("a pull request Agent Fleet is fixing", () => {
  const problems: Array<[string, Partial<PullRequestReview>]> = [["failing CI", CI_FAILS], ["a conflict", CONFLICTS], ["a blocking review", REVIEW_BLOCKS]];

  it.each(problems)("waits for the fix, not for a person, with %s", (_problem, review) => {
    const situations: Situation[] = [
      { review },
      { review, fix: { stage: "developing" } },
      { review: { ...review, pendingFix: "rewrite" }, fix: { stage: "failed", stopKind: "not-ready", needsPerson: "Refused" } },
      { review: { ...review, pendingFix: "update-base" }, fix: { stage: "not-needed", closure: makeClosure({}) } },
    ];

    for (const situation of situations) {
      expect(openBoard(situation)).toMatchObject({ group: "waiting-fix", needsYou: [], personAction: null });
    }
  });

  it.each(problems)("says on its page that it is being fixed, not that it waits for a merge, with %s", (_problem, review) => {
    expect(openBoard({ review, fix: { stage: "developing" } }).endReason).toBe("Pull request open, Agent Fleet is fixing it.");
    expect(openBoard({ review: CI_RUNS }).endReason).toBe("Pull request open, waiting for a merge.");
  });

  it.each(problems)("needs a person with %s once nothing will fix it", (_problem, review) => {
    const stopped: Situation = { review: { ...review, decision: "needs-human", reasons: ["Không agent nào đang sửa"] }, fix: { stage: "rejected" } };

    expect(openBoard(stopped)).toMatchObject({ group: "pull-request", needsYou: ["done"] });
  });

  it("leaves exactly one card in Needs you when its fix task was refused for good", () => {
    const board = openBoard({ review: { ...CI_FAILS, decision: "needs-human", unfixableReason: "đã viết 3 lần", reasons: ["đã viết 3 lần"] }, fix: { stage: "rejected", failureReason: "đã viết 3 lần" } });

    expect(board.needsYou).toEqual(["done"]);
    expect(board.fixGroup()).toBe("rejected");
  });

  it("is shown in the Waiting column, in a group that says nobody has to act", () => {
    const group = BOARD_COLUMNS.find(({ key }) => key === "waiting")?.groups.find(({ key }) => key === "waiting-fix");

    expect(group).toMatchObject({ title: "Waiting for fix", hint: expect.stringContaining("You do not have to do anything") });
    expect(isNeedsYouGroup("waiting-fix")).toBe(false);
  });
});

describe("a fix task the PR Reviewer Worker wrote", () => {
  it.each<[string, Partial<Task>, Partial<PullRequestReview>, GroupKey]>([
    ["intake checks it", { stage: "checking", checkRunId: "run-2" }, {}, "waiting-fix"],
    ["it waits for its intake", { stage: "backlog", isChecked: false }, {}, "waiting-fix"],
    ["it is written again", { stage: "failed", stopKind: "not-ready", needsPerson: "Refused" }, { pendingFix: "rewrite" }, "waiting-fix"],
    ["an agent works on it", { stage: "developing" }, {}, "developing"],
    ["it was refused for a setting only a person can change", { stage: "failed", stopKind: "not-ready", needsPerson: "Refused" }, { decision: "needs-human" }, "decide"],
  ])("is in the right group while %s", (_when, fix, review, expected) => {
    const board = openBoard({ review: { ...CI_FAILS, ...review }, fix });

    expect(board.fixGroup()).toBe(expected);
    expect(columnOf(board.fixGroup())).toBe(expected === "decide" ? "needs-you" : expected === "developing" ? "working" : "waiting");
  });

  it("does not take a fix task a person made with it", () => {
    expect(openBoard({ review: { ...CI_FAILS, fixTaskIds: [] }, fix: { stage: "checking", checkRunId: "run-2" } }).fixGroup()).toBe("queued");
  });
});
