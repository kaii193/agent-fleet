import type { PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { attentionItemsOf } from "./attention";
import { groupKeyOf, isNeedsYouGroup, type BoardContext } from "./board-groups";
import { collectPullRequestData } from "./board-pull-requests";
import { describeFeatureStatus } from "./feature-tasks";
import { needsYouCardOf } from "./needs-you-card";
import { makeLanding, makeRescueGiveUp, makeTask, SAMPLE_NOW } from "./sample-task";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const WORKER: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: CHECKED_AT, activeReviews: [], isRunning: false };
const FIXES = { url: URL, branch: "feat/sample", mergeBase: null };
const STALLED: Partial<Task> = { stage: "failed", stopKind: "stalled", needsPerson: "Các vòng gần nhất không tiến thêm." };

function boardOf(tasks: readonly Task[], review?: Partial<PullRequestReview>): BoardContext {
  const known = { id: "p1#1", projectId: "p1", repository: "shop", number: 1, title: "Sample", url: URL, baseRef: "main", headRef: "feat/sample", headSha: "a", isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: "a", reviewRunId: null, reviewVerdict: "blocking", reviewSummary: null, reviewPath: null, reviewError: null, decision: "needs-human", reasons: ["Không agent nào đang sửa"], checkedAt: CHECKED_AT, fixRequestedSha: "a", ...review } as PullRequestReview;
  return { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: true, pullRequests: collectPullRequestData(tasks, review ? [known] : [], WORKER) };
}

describe("a task the agents are stuck on", () => {
  it.each(["stalled", "oscillating", "budget"] as const)("has its own group and asks nothing of the person after a stop: %s", (stopKind) => {
    const task = makeTask({ ...STALLED, stopKind });
    const board = boardOf([task]);

    expect(groupKeyOf(task, board)).toBe("agents-stuck");
    expect(isNeedsYouGroup("agents-stuck")).toBe(false);
    expect(attentionItemsOf([task], board)).toEqual([]);
    expect(needsYouCardOf(task, board)).not.toBeNull();
  });

  it.each<[string, Partial<Task>, string]>([
    ["the diagnosis blames the task's own criteria", { specEscape: { at: CHECKED_AT, reason: "Hai tiêu chí trái nhau" } }, "decide"],
    ["a question is still open", { questions: [{ id: "q", question: "Giá nào?", assumed: "a", impact: "owner", status: "open", answer: null, round: 1 }] }, "decide"],
    ["a person stopped it", { isStoppedByPerson: true }, "decide"],
    ["it lacks a permission", { stopKind: "permission" }, "decide"],
    ["the rescue gave up", { rescueGaveUp: makeRescueGiveUp() }, "rescue-gave-up"],
  ])("still waits for the person when %s", (_when, changes, group) => {
    const task = makeTask({ ...STALLED, ...changes });

    expect(groupKeyOf(task, boardOf([task]))).toBe(group);
  });
});

describe("a pull request whose fixes did not work", () => {
  const opened = makeTask({ id: "opened", stage: "done", landings: [makeLanding("open")] });

  it.each<[string, Partial<Task>]>([["stalled", STALLED], ["ended without solving it", { stage: "done" }]])("moves with its task out of Needs you after the newest fix %s", (_how, changes) => {
    const fix = makeTask({ id: "fix", fixesPullRequest: FIXES, updatedAt: "2026-12-24T11:00:00.000Z", ...changes });
    const tasks = [opened, fix];
    const board = boardOf(tasks, {});

    expect(groupKeyOf(opened, board)).toBe("agents-stuck");
    expect(attentionItemsOf(tasks, board)).toEqual([]);
  });

  it.each<[string, Partial<Task>, Partial<PullRequestReview>]>([
    ["the fix waits for a permission", { ...STALLED, stopKind: "permission" }, {}],
    ["the review found nothing and a choice is left", { stage: "done" }, { reviewVerdict: "clear", reasons: ["Đổi file CI"] }],
    ["the fix task could not be created", STALLED, { fixError: "no developer" }],
  ])("still needs the person when %s", (_when, changes, review) => {
    const fix = makeTask({ id: "fix", fixesPullRequest: FIXES, ...changes });

    expect(groupKeyOf(opened, boardOf([opened, fix], review))).toBe("pull-request");
  });
});

describe("a feature with a part the agents are stuck on", () => {
  it("does not say the part needs the person or fixes itself", () => {
    const parent = makeTask({ id: "parent", integrationBranch: "feat/all" });
    const part = makeTask({ id: "part", parentId: "parent", ...STALLED });

    expect(describeFeatureStatus(parent, [parent, part]).text).toBe("1 part(s) stopped; the agents could not finish them");
  });
});
