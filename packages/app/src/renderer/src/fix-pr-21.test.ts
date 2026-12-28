import type { PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { handoverGapOf, rejectionTextFor, suspectTodoOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { attentionItemsOf } from "./attention";
import { groupKeyOf, pullRequestsOf, type BoardContext } from "./board-groups";
import { collectPullRequestData } from "./board-pull-requests";
import { makeLanding, makeTask, SAMPLE_NOW } from "./sample-task";
import { statusLineOf, WRITTEN_AGAIN_TEXT } from "./task-status-line";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const REFUSAL = handoverGapOf({ code: "no-proof", detail: "Each criterion must say how it is proven", items: ["the total is right"] });
const ADD_KEY = "[before-merge] Thêm khoá MAP_API_KEY vào .env của server staging";
const OLD_TEST = suspectTodoOf("shop: `test/cart.test.ts` (existing test changed)");
const WORKER: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: CHECKED_AT, activeReviews: [], isRunning: false };
const REVIEW: PullRequestReview = { id: "p1#1", projectId: "p1", repository: "shop", number: 1, title: "Sample", url: URL, baseRef: "main", headRef: "feat/sample", headSha: "a", isDraft: false, labels: [], checks: "failing", failingChecks: ["unit"], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: null, reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "blocked", reasons: ["CI failing: unit"], checkedAt: CHECKED_AT, fixRequestedSha: "a", fixTaskIds: ["fix"], pendingFix: "rewrite" };

interface Situation {
  worker?: Partial<WorkerInfo> | null;
  review?: Partial<PullRequestReview>;
  fix?: Partial<Task>;
  hasOpeningTask?: boolean;
}

function openBoard({ worker = {}, review = {}, fix = {}, hasOpeningTask = true }: Situation) {
  const opening = makeTask({ id: "opening", stage: "done", landings: [{ ...makeLanding("open"), prUrl: URL, agentHead: "a", openedAt: "2026-12-24T11:29:00.000Z" }] });
  const fixTask = makeTask({ id: "fix", title: "Fix CI", stage: "failed", stopKind: "not-ready", needsPerson: REFUSAL.reason, handoverGaps: [REFUSAL], fixesPullRequest: { url: URL, branch: "feat/sample", mergeBase: null }, ...fix });
  const tasks = hasOpeningTask ? [opening, fixTask] : [fixTask];
  const board: BoardContext = { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: true, pullRequests: collectPullRequestData(tasks, [{ ...REVIEW, ...review }], worker && { ...WORKER, ...worker }) };
  const group = groupKeyOf(fixTask, board);
  return { group, line: statusLineOf(fixTask, { group, waitsFor: [] }), needsYou: attentionItemsOf(tasks, board).map(({ taskId }) => taskId), standing: pullRequestsOf(opening, board)[0]?.standing };
}

const NOBODY_REWRITES_IT: Array<[string, Situation]> = [
  ["the worker is off", { worker: { isEnabled: false } }],
  ["the worker is in shadow mode", { worker: { mode: "shadow" } }],
  ["the worker does not cover the repository", { worker: { projectIds: ["another"] } }],
  ["there is no worker", { worker: null }],
  ["the pull request is a draft", { review: { isDraft: true, decision: "skipped", reasons: ["Draft pull request"] } }],
  ["the pull request is labelled wip", { review: { labels: ["wip"], decision: "skipped", reasons: ["Labelled wip"] } }],
  ["the pull request is labelled do-not-merge", { review: { labels: ["do-not-merge"], decision: "skipped", reasons: ["Labelled do-not-merge"] } }],
];

describe("a refused fix task whose saved review still promises a rewrite", () => {
  it.each(NOBODY_REWRITES_IT)("waits for a person in Decide or approve when %s", (_when, situation) => {
    const { group, line, needsYou } = openBoard(situation);

    expect(group).toBe("decide");
    expect(needsYou).toContain("fix");
    expect(line).toBe(rejectionTextFor([REFUSAL]));
    expect(line).not.toContain(WRITTEN_AGAIN_TEXT);
  });

  it.each(NOBODY_REWRITES_IT)("has its card in Needs you when no task opened the pull request and %s", (_when, situation) => {
    const { group, needsYou } = openBoard({ ...situation, hasOpeningTask: false });

    expect(group).toBe("decide");
    expect(needsYou).toContain("fix");
  });

  it("stays in Waiting for fix while the worker will write it again", () => {
    expect(openBoard({})).toMatchObject({ group: "waiting-fix", line: WRITTEN_AGAIN_TEXT, needsYou: [], standing: { kind: "fixing" } });
  });
});

describe("the card of a pull request with open setup and a refused fix task", () => {
  it("says that no agent fixes it when the worker is off", () => {
    expect(openBoard({ worker: { isEnabled: false }, review: { manualChecks: [ADD_KEY] } }).standing).toMatchObject({ kind: "setup", noFixReason: expect.stringContaining("Không agent nào đang sửa") });
  });

  it("does not say so while the worker will write the fix task again", () => {
    const { standing } = openBoard({ review: { manualChecks: [ADD_KEY] } });

    expect(standing?.kind).toBe("setup");
    expect(standing?.noFixReason).toBeUndefined();
  });
});

describe("what Agent Fleet still does by itself", () => {
  it.each([true, false])("keeps a fix task that intake checks in Waiting for fix when the worker is on: %s", (isEnabled) => {
    const { group, needsYou } = openBoard({ worker: { isEnabled }, review: { pendingFix: null }, fix: { stage: "checking", checkRunId: "run-2", stopKind: null, needsPerson: null }, hasOpeningTask: false });

    expect(group).toBe("waiting-fix");
    expect(needsYou).toEqual([]);
  });

  it("asks nothing of a person about a changed old test while CI runs", () => {
    const review: Partial<PullRequestReview> = { decision: "waiting", checks: "pending", failingChecks: [], reasons: ["CI is still running"], manualChecks: [OLD_TEST], fixTaskIds: [], fixRequestedSha: null, pendingFix: null };

    expect(openBoard({ review, fix: { stage: "done", stopKind: null, needsPerson: null } })).toMatchObject({ needsYou: [], standing: { kind: "waiting" } });
  });
});
