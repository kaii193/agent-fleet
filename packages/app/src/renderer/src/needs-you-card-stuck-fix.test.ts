import { describe, expect, it } from "vitest";
import { isCardText, mergeReasonLinesOf, standingOf, type PullRequestReview, type Task, type WorkerInfo } from "@agent-fleet/shared";
import type { BoardContext } from "./board-groups";
import { needsYouCardOf } from "./needs-you-card";
import { makeTask, SAMPLE_NOW } from "./sample-task";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const BEFORE_CHECK = "2026-12-24T11:00:00.000Z";
const FIX_TASK_ID = "fix-task";
const FIX_TASK_TITLE = "Fix the pull request";
const WAITING_CARD = { what: "Task sửa PR đang chờ bạn.", todo: "Mở task sửa đó để trả lời.", note: null };
const WORKER = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 10, lastCheckedAt: CHECKED_AT } as unknown as WorkerInfo;
const REVIEW = {
  url: URL,
  projectId: "p1",
  checkedAt: CHECKED_AT,
  decision: "needs-human",
  checks: "passing",
  mergeable: "MERGEABLE",
  failingChecks: [],
  isDraft: false,
  manualChecks: [],
  manualChecksDone: [],
  reviewVerdict: "clear",
  reasons: mergeReasonLinesOf([{ code: "code-unreviewed", text: "Code chưa được review" }]),
} as unknown as PullRequestReview;

const doneTask = makeTask({ stage: "done", landings: [{ projectId: "p1", branch: "feat/a", prUrl: URL, autoMerge: false, state: "open", note: null, pullRequest: null }] });
const fixTaskIn = (stage: Task["stage"]): Task => makeTask({ id: FIX_TASK_ID, title: FIX_TASK_TITLE, stage, checkRunId: null, updatedAt: BEFORE_CHECK, fixesPullRequest: { url: URL, branch: "feat/a" } });

function boardWith(fixTasks: Task[]): BoardContext {
  return {
    tasksById: new Map([doneTask, ...fixTasks].map((task) => [task.id, task])),
    now: SAMPLE_NOW,
    rescuerActs: true,
    pullRequests: { reviewsByUrl: new Map([[URL, REVIEW]]), fixTasksByUrl: new Map([[URL, fixTasks]]), earlierByUrl: new Map(), worker: WORKER },
  };
}

describe("the card of a pull request with a fix task", () => {
  it.each(["needs-input", "awaiting-approval", "on-hold"] as const)("points to the fix task that waits for the person in %s", (stage) => {
    const fixTask = fixTaskIn(stage);
    const standing = standingOf({ url: URL, projectId: "p1", review: REVIEW, landing: doneTask.landings[0] ?? null, worker: WORKER, fixTasks: [fixTask], rescuerActs: true });
    const card = needsYouCardOf(doneTask, boardWith([fixTask]));

    expect(standing.kind).toBe("needs-person");
    expect(standing.action).toContain(FIX_TASK_TITLE);
    expect(card).toEqual(WAITING_CARD);
    expect(card && isCardText(card)).toBe(true);
  });

  it.each([
    ["no fix task", []],
    ["a finished fix task", [fixTaskIn("done")]],
  ])("still asks for a review and a merge with %s", (_name, fixTasks) => {
    expect(needsYouCardOf(doneTask, boardWith(fixTasks))).toEqual({ what: "Code chưa được review.", todo: "Xem PR rồi merge.", note: null });
  });
});
