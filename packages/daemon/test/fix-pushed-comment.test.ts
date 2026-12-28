import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task, TaskLanding } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixTaskStandingOf } from "../src/fix-task-standing.ts";
import { PullRequestReviewer, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const NO_COMMIT = "ended, no new commit on the pull request yet";
const PUSHED = "Agent Fleet fix task 12345678 pushed its fix to the pull request, waiting for the next check";
const PUSHED_LINE = "Task `12345678` đã đẩy bản sửa lên pull request, đang chờ lần kiểm tra tiếp theo.";
const FAILING: OpenPullRequest = { number: 12, title: "Add a cart", url: "https://fake.invalid/pr/12", body: "", headRef: "feat/cart", headSha: "a", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: ["src/cart.ts"] };
const CONFLICTING: OpenPullRequest = { ...FAILING, mergeable: "CONFLICTING", checks: "passing", failingChecks: [] };
const MERGED: TaskLanding = { projectId: "p1", branch: "fix/cart", prUrl: null, autoMerge: false, state: "merged", note: "Merged into feat/cart" };
const NOTHING_TO_LAND: TaskLanding = { ...MERGED, state: "local", note: "No changes to land" };

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-fix-pushed-"));
});
afterEach(() => removeFolder(dataDir));

async function blockedWithFixTask(pullRequest: OpenPullRequest) {
  const worker = { isEnabled: true };
  const listed = [pullRequest];
  const comments: string[] = [];
  const squashMerge = vi.fn(async () => undefined);
  let fixTask: Task | undefined;
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async () => Promise.reject(new Error("No review is expected")),
    findRun: () => undefined,
    removeRunWorktree: async () => undefined,
    isEnabled: () => worker.isEnabled,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => (fixTask ? [fixTask] : []),
    fixTaskStandingOf: (_projectId, taskId) => fixTaskStandingOf({ taskId, task: fixTask, rescuerActs: true }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask: async ({ title }) => {
      fixTask = { id: "12345678-9", title, stage: "developing", homeProjectId: "p1", landings: [] as TaskLanding[] } as Task;
      return fixTask;
    },
    writeFixTask: async () => ({ canFix: true, blocker: null, title: "Fix the cart", description: "Fix it.", goal: null }),
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pnpm test"],
    filesOnBranch: async () => [],
    fixTaskGaps: () => [],
    maxParallelReviews: () => 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date("2026-12-28T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    listMine: async () => listed,
    failureLog: async () => "test failed",
    squashMerge,
    upsertStatusComment: async (_repoPath, _number, body) => void comments.push(body),
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  await reviewer.poll();
  expect(comments.at(-1)).toContain("Agent Fleet đang sửa bằng task `12345678`.");
  comments.length = 0;
  const finishFixTask = async (landings: TaskLanding[]) => {
    fixTask = { ...fixTask, stage: "done", landings } as Task;
    await reviewer.fixTaskChanged(pullRequest.url);
  };
  return { host, source, reviewer, worker, comments, squashMerge, finishFixTask, review: () => reviewer.list()[0] };
}

describe("a fix task that merged its commit into the pull request's branch", () => {
  it.each([
    ["failing CI", FAILING],
    ["a conflict", CONFLICTING],
  ])("is reported as pushed and waiting for the next check, still blocked and not merged: %s", async (problem, pullRequest) => {
    const { comments, squashMerge, finishFixTask, reviewer, review } = await blockedWithFixTask(pullRequest);

    await finishFixTask([MERGED]);
    console.log(`Fix pushed, ${problem}:\n${comments.join("\n---\n")}\n\ndecision: ${review()?.decision}, merges: ${squashMerge.mock.calls.length}`);

    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(PUSHED);
    expect(comments[0]).toContain(PUSHED_LINE);
    expect(comments[0]).not.toContain("no new commit");
    expect(review()?.decision).toBe("blocked");

    await reviewer.poll();
    expect(review()?.decision).toBe("blocked");
    expect(squashMerge).not.toHaveBeenCalled();
  });

  it("writes no comment while the PR Reviewer Worker is off", async () => {
    const { comments, worker, finishFixTask, review } = await blockedWithFixTask(FAILING);
    worker.isEnabled = false;

    await finishFixTask([MERGED]);
    console.log(`Worker off, fix pushed: ${comments.length} comments written`);

    expect(review()?.reasons.join()).toContain(PUSHED);
    expect(comments).toEqual([]);
  });
});

describe("a fix task that ended without a commit on the pull request", () => {
  it.each([
    ["nothing to land", [NOTHING_TO_LAND]],
    ["no landing", []],
    ["a merge in another repository only", [NOTHING_TO_LAND, { ...MERGED, projectId: "p2" }]],
  ])("is still reported as having no new commit: %s", async (outcome, landings) => {
    const { comments, finishFixTask, review } = await blockedWithFixTask(FAILING);

    await finishFixTask(landings);
    console.log(`No commit pushed, ${outcome}:\n${comments.join("\n---\n")}`);

    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(NO_COMMIT);
    expect(comments[0]).not.toContain("pushed its fix");
    expect(comments[0]).not.toContain("đã đẩy bản sửa");
    expect(review()?.decision).toBe("blocked");
  });
});

it("loads a state file written before the pushed fix was recorded", async () => {
  const { host, source } = await blockedWithFixTask(FAILING);
  const statePath = join(dataDir, "pr-reviews.json");
  const saved = JSON.parse(await readFile(statePath, "utf8")) as Array<Record<string, unknown>>;
  await writeFile(statePath, JSON.stringify(saved.map((review) => ({ ...review, isFixPushed: undefined }))));

  const restarted = new PullRequestReviewer(host, source, dataDir);
  await restarted.load();

  expect(restarted.list()).toMatchObject([{ number: 12, isFixPushed: false }]);
});
