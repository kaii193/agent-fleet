import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HandoverGap, Task } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FixTaskContext, WrittenFixTask } from "../src/fix-task-writer.ts";
import { PullRequestReviewer, type FixTaskSpec, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const WRITTEN_TEXT = "Written by the model";
const WRITTEN: WrittenFixTask = { canFix: true, blocker: null, title: "Written", description: WRITTEN_TEXT, goal: null };
const PULL_REQUEST: OpenPullRequest = { number: 12, title: "Add a cart", url: "https://fake.invalid/pr/12", body: "", headRef: "feat/cart", headSha: "a", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: ["src/cart.ts"] };
const gapOf = (reason: string): HandoverGap => ({ code: "no-proof", count: 1, detail: reason, reason, todo: "thêm Proof", items: [] });
const WRITTEN_GAP = gapOf("bản viết thiếu Proof");
const STANDARD_GAP = gapOf("mô tả viết sẵn thiếu Proof");
const isWritten = ({ description }: FixTaskSpec) => description.startsWith(WRITTEN_TEXT);

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-second-writer-"));
});
afterEach(() => removeFolder(dataDir));

async function reviewWith(writeFixTask: PullRequestReviewerHost["writeFixTask"], standardGaps: HandoverGap[]) {
  const createFixTask = vi.fn(async ({ title }: FixTaskSpec) => ({ id: "12345678-9", title }) as Task);
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async () => Promise.reject(new Error("No review is expected")),
    findRun: () => undefined,
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => [],
    fixTaskStandingOf: () => ({ isRunning: true, stop: null }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask,
    writeFixTask,
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pnpm test"],
    filesOnBranch: async () => [],
    fixTaskGaps: (spec) => (isWritten(spec) ? [WRITTEN_GAP] : standardGaps),
    maxParallelReviews: () => 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date("2026-12-25T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    listMine: async () => [PULL_REQUEST],
    failureLog: async () => "test failed",
    squashMerge: async () => undefined,
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  await reviewer.poll();
  return { createFixTask, review: reviewer.list()[0] };
}

const failingAtCall = (failingCall: number) => {
  let calls = 0;
  return vi.fn(async (_context: FixTaskContext) => {
    calls += 1;
    if (calls === failingCall) throw new Error("The model is not reachable");
    return WRITTEN;
  });
};

describe("a first text with gaps and a second writer call that fails", () => {
  it("creates the fix task from the standard text when that text has no gap", async () => {
    const write = failingAtCall(2);
    const { createFixTask, review } = await reviewWith(write, []);

    expect(write).toHaveBeenCalledTimes(2);
    expect(createFixTask).toHaveBeenCalledTimes(1);
    expect(createFixTask.mock.calls[0]?.[0].title).toBe("Fix CI on PR #12: test");
    expect(createFixTask.mock.calls[0]?.[0].description).not.toContain(WRITTEN_TEXT);
    expect(review?.decision).toBe("blocked");
  });

  it("says that the writer call failed, not that the task was written twice, when the standard text has gaps too", async () => {
    const { createFixTask, review } = await reviewWith(failingAtCall(2), [STANDARD_GAP]);

    expect(createFixTask).not.toHaveBeenCalled();
    expect(review?.decision).toBe("needs-human");
    expect(review?.reasons[0]).toContain("lần gọi agent viết lại task sửa bị lỗi");
    expect(review?.reasons[0]).toContain(STANDARD_GAP.reason);
    expect(review?.reasons[0]).not.toContain("hai lần");
  });
});

describe("the other ends of writing a fix task", () => {
  it("still creates the task from the standard text when the first call fails", async () => {
    const write = failingAtCall(1);
    const { createFixTask } = await reviewWith(write, []);

    expect(write).toHaveBeenCalledTimes(1);
    expect(createFixTask.mock.calls[0]?.[0].description).not.toContain(WRITTEN_TEXT);
  });

  it("still goes to a person with the same reason when all three written texts have gaps", async () => {
    const { createFixTask, review } = await reviewWith(async () => WRITTEN, []);

    expect(createFixTask).not.toHaveBeenCalled();
    expect(review?.reasons[0]).toContain(`đã viết task sửa 3 lần mà vẫn chưa giao được cho agent (${WRITTEN_GAP.reason})`);
  });
});
