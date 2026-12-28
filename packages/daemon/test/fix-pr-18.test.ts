import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task, TaskLanding } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixTaskStandingOf } from "../src/fix-task-standing.ts";
import { PullRequestReviewer, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const FILES_THAT_WERE_IN_CONFLICT = ["packages/daemon/src/pr-reviewer.ts"];
const CONFLICT_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})/m;
const FIX_TASK_ID = "12345678-9";
const THIRD_ROUND = "Lần review thứ 3";
const PUSHED_LINE = "Task `12345678` đã đẩy bản sửa lên pull request, đang chờ lần kiểm tra tiếp theo.";
const PULL_REQUEST: OpenPullRequest = { number: 18, title: "Add a price", url: "https://fake.invalid/pr/18", body: "", headRef: "feat/price", headSha: "c", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: ["src/price.ts"] };
const MERGED: TaskLanding = { projectId: "p1", branch: "fix/price", prUrl: null, autoMerge: false, state: "merged", note: "Merged into feat/price" };
const FOLLOW_UP = { title: "Rounding is wrong", locations: ["src/price.ts:12"], detail: "" };
const blockedAt = (...shas: string[]) => shas.map((sha) => ({ sha, reportPath: null, summary: null, at: "" }));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-fix-pr-18-"));
});
afterEach(() => removeFolder(dataDir));

async function reviewerWith(savedReview: { fixTaskIds?: string[]; [field: string]: unknown }) {
  const { body: _body, files: _files, ...known } = PULL_REQUEST;
  const saved = { ...known, id: "p1#18", projectId: "p1", repository: "shop", protectedPaths: [], manualChecks: [], reviewedSha: "c", reviewRunId: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "reviewing", reasons: [], checkedAt: "", ...savedReview };
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify([saved]));
  let fixTask = { id: FIX_TASK_ID, title: "Fix the price", stage: "developing", homeProjectId: "p1", landings: [] as TaskLanding[] } as Task;
  const comments: string[] = [];
  const squashMerge = vi.fn(async () => undefined);
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async () => Promise.reject(new Error("No review is expected")),
    findRun: () => undefined,
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => (savedReview.fixTaskIds ? [fixTask] : []),
    fixTaskStandingOf: (_projectId, taskId) => fixTaskStandingOf({ taskId, task: fixTask, rescuerActs: true }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask: async () => Promise.reject(new Error("No new fix task is expected")),
    writeFixTask: async () => Promise.reject(new Error("No new fix task is expected")),
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pnpm test"],
    filesOnBranch: async () => ["src/price.ts"],
    fixTaskGaps: () => [],
    followUpTasks: {
      exists: () => false,
      gapsOf: () => [],
      ensure: async () => Promise.reject(new Error("no disk")),
      removeUnstarted: async () => undefined,
      start: async () => undefined,
      startMerged: async () => undefined,
    },
    maxParallelReviews: () => 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date("2026-12-28T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    listMine: async () => [PULL_REQUEST],
    failureLog: async () => "",
    squashMerge,
    upsertStatusComment: async (_repoPath, _number, body) => void comments.push(body),
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  await reviewer.load();
  await reviewer.poll();
  const pushFix = async () => {
    fixTask = { ...fixTask, stage: "done", landings: [MERGED] };
    await reviewer.fixTaskChanged(PULL_REQUEST.url);
  };
  const review = () => reviewer.list()[0];
  const print = (title: string) => console.log(`${title}\n${comments.at(-1) ?? "(no comment)"}\n\ndecision: ${review()?.decision}\nreasons: ${review()?.reasons.join(" | ")}\nmerges: ${squashMerge.mock.calls.length}`);
  return { reviewer, comments, squashMerge, pushFix, review, print };
}

it.each(FILES_THAT_WERE_IN_CONFLICT)("has no conflict marker left in %s", async (file) => {
  const text = await readFile(new URL(`../../../${file}`, import.meta.url), "utf8");
  console.log(`${file}: ${text.split("\n").length} lines read, conflict marker: ${CONFLICT_MARKER.test(text)}`);
  expect(text).not.toMatch(CONFLICT_MARKER);
});

describe("a pull request in its third review round", () => {
  it("says that the fix was pushed and which round it is, and is not merged", async () => {
    const { reviewer, comments, squashMerge, pushFix, review, print } = await reviewerWith({ reviewVerdict: "blocking", reviewSummary: "The total is lost.", blockedReviews: blockedAt("a", "b", "c"), fixTaskIds: [FIX_TASK_ID], fixRequestedSha: "c" });
    expect(comments.at(-1)).toContain("Agent Fleet đang sửa bằng task `12345678`.");

    await pushFix();
    print("Round 3, fix pushed:");

    expect(comments.at(-1)).toContain(PUSHED_LINE);
    expect(comments.at(-1)).toContain(THIRD_ROUND);
    expect(comments.at(-1)).not.toContain("no new commit");
    await reviewer.poll();
    expect(review()?.decision).toBe("blocked");
    expect(squashMerge).not.toHaveBeenCalled();
  });

  it("waits for a person when its follow-up task cannot be made", async () => {
    const { comments, squashMerge, review, print } = await reviewerWith({ reviewVerdict: "clear", blockedReviews: blockedAt("a", "b"), followUps: [FOLLOW_UP] });
    print("Round 3, follow-up task refused:");

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("no disk")] });
    expect(comments.at(-1)).toContain("no disk");
    expect(squashMerge).not.toHaveBeenCalled();
  });
});

it("still merges a clear pull request with no fix task and nothing to follow up", async () => {
  const { squashMerge, review, print } = await reviewerWith({ reviewVerdict: "clear" });
  print("Clear review:");

  expect(squashMerge).toHaveBeenCalledTimes(1);
  expect(review()?.decision).toBe("merged");
});
