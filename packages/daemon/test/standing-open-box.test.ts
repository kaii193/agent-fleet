import { standingOf, type LandingPullRequest, type PullRequestReview, type PullRequestStandingInput, type Task, type TaskLanding, type WorkerInfo } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { decide } from "../src/pr-reviewer.ts";

const URL = "https://fake.invalid/pr/12";
const BOX = "Thêm khoá MAP_API_KEY vào server staging";
const SETUP_ACTION = `Do this, then confirm it: ${BOX}`;
const SETUP_REASON = `Waiting for setup only a person can do: ${BOX}`;
const TO_DO = "Bạn cần tự sửa pull request này, hoặc xử lý lý do trên để Agent Fleet sửa tiếp.";
const CI_FAILING = "CI failing: unit tests";
const STOP_CAUSE = "Hết ngân sách sau 8 vòng";
const STOP = `Không agent nào đang sửa; task sửa 12345678 đã dừng: ${STOP_CAUSE}`;
const FIX_TASK_ID = "12345678-9";
const CHECKED_AT = "2026-12-25T08:00:00.000Z";
const WORKER = { isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, lastCheckedAt: CHECKED_AT } as unknown as WorkerInfo;

const FACTS = {
  url: URL, projectId: "p1", baseRef: "main", headSha: "a", reviewedSha: null, reviewVerdict: null, reviewSummary: null, reviewError: null, isDraft: false, labels: [], checks: "failing", failingChecks: ["unit tests"], mergeable: "MERGEABLE", protectedPaths: [],
  manualChecks: [`[before-merge] ${BOX}`], manualChecksDone: [], checkedAt: CHECKED_AT, fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, fixTaskStop: null, isFixTaskRunning: false, fixError: null,
} as unknown as PullRequestReview;

const reviewOf = (fields: Partial<PullRequestReview>): PullRequestReview => ({ ...FACTS, ...fields, ...decide({ ...FACTS, ...fields }) });
const fixTaskOf = (fields: Partial<Task>) => ({ id: FIX_TASK_ID, title: "Fix CI", stage: "failed", steps: [], checkRunId: null, stopKind: "budget", needsPerson: STOP_CAUSE, isRetryable: false, isStoppedByPerson: false, createdAt: CHECKED_AT, updatedAt: CHECKED_AT, ...fields }) as unknown as Task;
const landingOf = (fields: Partial<LandingPullRequest>) => ({ projectId: "p1", prUrl: URL, state: "open", openedAt: CHECKED_AT, pullRequest: { isDraft: false, mergeable: "MERGEABLE", checks: "failing", failingChecks: ["unit tests"], setupTodos: [`[before-merge] ${BOX}`], checkedAt: CHECKED_AT, ...fields } }) as unknown as TaskLanding;
const standing = (input: Partial<PullRequestStandingInput>) => standingOf({ url: URL, projectId: "p1", review: null, landing: null, worker: WORKER, fixTasks: [], rescuerActs: false, ...input });

const STOPPED = { fixTaskIds: [FIX_TASK_ID], fixRequestedSha: "a", fixTaskStop: STOP };

describe("a pull request with an open box that no agent is fixing", () => {
  it.each([
    ["CI fails", {}, CI_FAILING],
    ["it conflicts", { mergeable: "CONFLICTING" }, "It conflicts with its base branch"],
  ] as const)("gives the reason of the stopped fix task and what to do beside the box when %s", (_, problem, shownProblem) => {
    const { kind, action, reasons, noFixReason } = standing({ review: reviewOf({ ...STOPPED, ...problem }), fixTasks: [fixTaskOf({})] });

    expect(kind).toBe("setup");
    expect(action).toBe(`${SETUP_ACTION} · ${STOP}. ${TO_DO}`);
    expect(noFixReason).toBe(`${STOP}. ${TO_DO}`);
    expect(reasons.slice(0, 3)).toEqual([SETUP_REASON, noFixReason, shownProblem]);
  });

  it("gives it too when the agent review blocks the commit", () => {
    const review = reviewOf({ ...STOPPED, checks: "passing", failingChecks: [], reviewedSha: "a", reviewVerdict: "blocking" });

    expect(standing({ review }).action).toContain(STOP);
  });

  it("gives the reason why no fix task could be created, and does not repeat what to do", () => {
    const unfixableReason = "task sửa không tạo được (thiếu quyền). Bạn cần tự sửa pull request này.";
    const { kind, action } = standing({ review: reviewOf({ fixRequestedSha: "a", unfixableReason }) });

    expect(kind).toBe("setup");
    expect(action).toBe(`${SETUP_ACTION} · Agent Fleet không tự sửa được: ${unfixableReason}`);
  });

  it("gives the error of a fix task that could not be created", () => {
    const { kind, action } = standing({ review: reviewOf({ fixError: "đĩa đầy" }) });

    expect(kind).toBe("setup");
    expect(action).toBe(`${SETUP_ACTION} · The fix task could not be created: đĩa đầy. ${TO_DO}`);
  });

  it("says that every allowed fix task was tried", () => {
    const { action } = standing({ review: reviewOf({ fixTaskIds: ["1", "2", "3"], fixRequestedSha: "old" }) });

    expect(action).toContain("đã thử 3 task sửa mà CI vẫn hỏng; cần bạn xem và sửa");
    expect(action).not.toContain(TO_DO);
  });

  it.each([["the worker is on", WORKER], ["the worker is off", { ...WORKER, isEnabled: false }]])("gives the reason of the newest fix task when it was never reviewed and %s", (_, worker) => {
    const older = fixTaskOf({ id: "87654321-0", needsPerson: "Lý do cũ", createdAt: "2026-12-24T08:00:00.000Z" });
    const { action } = standing({ worker, landing: landingOf({}), fixTasks: [fixTaskOf({}), older] });

    expect(action).toBe(`${SETUP_ACTION} · ${STOP}. ${TO_DO}`);
  });
});

describe("a pull request with an open box and no reason to show", () => {
  it.each([
    ["nothing blocks it", { review: reviewOf({ checks: "passing", failingChecks: [] }) }],
    ["CI passes again", { review: reviewOf({ ...STOPPED, checks: "passing", failingChecks: [] }), fixTasks: [fixTaskOf({})] }],
    ["CI passes again in a newer reading of the pull request", { review: reviewOf(STOPPED), landing: landingOf({ checks: "passing", failingChecks: [], checkedAt: "2026-12-25T09:00:00.000Z" }), fixTasks: [fixTaskOf({})] }],
    ["a fix task runs", { review: reviewOf({ ...STOPPED, fixTaskStop: null, isFixTaskRunning: true }), fixTasks: [fixTaskOf({ stage: "developing" })] }],
    ["the worker creates a task for the new commit at its next check", { review: reviewOf({ ...STOPPED, fixRequestedSha: "old" }), fixTasks: [fixTaskOf({})] }],
  ])("keeps the text of the box alone when %s", (_, input) => {
    const { kind, action, noFixReason } = standing(input);

    expect(kind).toBe("setup");
    expect(action).toBe(SETUP_ACTION);
    expect(noFixReason).toBeUndefined();
  });
});
