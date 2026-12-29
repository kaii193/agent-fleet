import type { PullRequestReview, Task, WorkerInfo } from "@agent-fleet/shared";
import { expect, it } from "vitest";
import { groupTasks, type BoardContext } from "./board-groups";
import { collectPullRequestData } from "./board-pull-requests";
import { makeLanding, makeTask, SAMPLE_NOW } from "./sample-task";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const WORKER: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: CHECKED_AT, activeReviews: [], isRunning: false };
const REVIEW: PullRequestReview = { id: "p1#1", projectId: "p1", repository: "shop", number: 1, title: "Sample", url: URL, baseRef: "main", headRef: "feat/all", headSha: "a", isDraft: false, labels: [], checks: "failing", failingChecks: ["test"], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: null, reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "needs-human", reasons: ["Không agent nào đang sửa"], checkedAt: CHECKED_AT, fixRequestedSha: "a", fixTaskIds: ["fix"] };

function groupsOf(tasks: readonly Task[], reviews: PullRequestReview[] = []): Record<string, string[]> {
  const board: BoardContext = { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: true, pullRequests: collectPullRequestData(tasks, reviews, WORKER) };
  return Object.fromEntries([...groupTasks(tasks, board)].map(([group, members]) => [group, members.map((task) => task.id)]));
}

it("shows a feature whose pull request fix stalled among the tasks the agents are stuck on", () => {
  const feature = makeTask({ id: "feature", integrationBranch: "feat/all", stage: "done", landings: [makeLanding("open")] });
  const fix = makeTask({ id: "fix", stage: "failed", stopKind: "stalled", needsPerson: "Các vòng gần nhất không tiến thêm.", fixesPullRequest: { url: URL, branch: "feat/all", mergeBase: null } });
  const groups = groupsOf([feature, fix], [REVIEW]);
  console.log("Feature done, its pull request fix stalled:", JSON.stringify(groups));

  expect(groups).toEqual({ "agents-stuck": ["feature", "fix"] });
});

it.each(["budget", "stalled"] as const)("shows a feature whose final check stopped there too: %s", (stopKind) => {
  const feature = makeTask({ id: "feature", integrationBranch: "feat/all", stage: "failed", stopKind, needsPerson: "Bước kiểm tra cuối không qua." });
  const groups = groupsOf([feature]);
  console.log(`Feature failed, its final check stopped as ${stopKind}:`, JSON.stringify(groups));

  expect(groups).toEqual({ "agents-stuck": ["feature"] });
});
