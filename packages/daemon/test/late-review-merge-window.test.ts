import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Run, Task } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullRequestReviewer, type FollowUpTaskSpec, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource, type SquashMerge } from "../src/pr-reviewer.ts";
import { WAIT } from "./fixtures/fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const FIRST = "https://fake.invalid/pr/1";
const SECOND = "https://fake.invalid/pr/2";
const blocked = (sha: string) => ({ sha, reportPath: null, summary: null, at: "" });
const reportWith = (followUp: string) => `# Review\n\n## Important\nNone\n\n## Follow-up\n${followUp}\n\nSummary: Ổn.\nVerdict: clear\n`;
const DEFERRED = reportWith("### 1. Rounding is wrong\n`src/price.ts:12`");
const NOTHING_LEFT = reportWith("None");

const pullRequestOf = (number: number, url: string): OpenPullRequest => ({ number, title: `Change ${number}`, url, body: "", headRef: `feat/pr-${number}`, headSha: "c", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: ["src/price.ts"] });

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-merge-window-"));
});
afterEach(() => removeFolder(dataDir));

// Two pull requests at round 3: the first may merge, the second is still being reviewed.
async function openReviewer({ canCreateTask = true, earlierTask = false } = {}) {
  const reportPath = join(dataDir, "pr-reviews", "shop-2.md");
  const saved = (number: number, url: string, changes: object) => {
    const { body: _body, files: _files, ...known } = pullRequestOf(number, url);
    return { ...known, id: `p1#${number}`, projectId: "p1", repository: "shop", protectedPaths: [], manualChecks: [], reviewedSha: "c", reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "reviewing", reasons: [], checkedAt: "", blockedReviews: [blocked("a"), blocked("b")], ...changes };
  };
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify([saved(1, FIRST, { reviewVerdict: "clear" }), saved(2, SECOND, { reviewRunId: "run-2", reviewPath: reportPath })]));
  const run = { id: "run-2", status: "running" } as Run;
  const tasks = new Map<string, FollowUpTaskSpec>(earlierTask ? [["earlier-task", { url: SECOND } as FollowUpTaskSpec]] : []);
  const merges: Array<{ url: string; tasks: string[] }> = [];
  let duringFirstMerge = async () => undefined as void;
  const ensure = vi.fn(async (spec: FollowUpTaskSpec) => {
    if (!canCreateTask) throw new Error("no disk");
    tasks.set("new-task", spec);
    return { id: "new-task", title: spec.title } as Task;
  });
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async () => Promise.reject(new Error("No review is expected")),
    findRun: () => run,
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => [],
    fixTaskStandingOf: () => ({ isRunning: true, stop: null }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask: async () => Promise.reject(new Error("No fix task is expected")),
    writeFixTask: async () => Promise.reject(new Error("No fix task is expected")),
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pnpm test"],
    filesOnBranch: async () => ["src/price.ts"],
    fixTaskGaps: () => [],
    followUpTasks: {
      exists: (id) => tasks.has(id),
      gapsOf: () => [],
      ensure,
      removeUnstarted: async (url) => {
        for (const [id, spec] of tasks) if (spec.url === url) tasks.delete(id);
      },
      start: async () => undefined,
      startMerged: async () => undefined,
    },
    maxParallelReviews: () => 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date("2026-12-28T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    listMine: async () => [pullRequestOf(1, FIRST), pullRequestOf(2, SECOND)],
    failureLog: async () => "",
    squashMerge: async (_repoPath: string, { url }: SquashMerge) => {
      merges.push({ url, tasks: [...tasks].filter(([, spec]) => spec.url === url).map(([id]) => id) });
      if (url === FIRST) await duringFirstMerge();
    },
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  await reviewer.load();
  const finishReview = async (report: string) => {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, report);
    void reviewer.onRunFinished({ ...run, status: "succeeded", startedAt: null, finishedAt: null, failureReason: null, totalCostUsd: 0 });
    await vi.waitFor(() => expect(second()?.reviewVerdict).toBe("clear"), WAIT);
  };
  const second = () => reviewer.list().find((review) => review.number === 2);
  const pollWhileSecondReviewEnds = async (report: string) => {
    duringFirstMerge = () => finishReview(report);
    await reviewer.poll();
  };
  return { pollWhileSecondReviewEnds, second, merges, tasks, ensure };
}

describe("a review that ends while another pull request is being merged", () => {
  it("gets its follow-up task before it is merged", async () => {
    const { pollWhileSecondReviewEnds, second, merges, ensure } = await openReviewer();
    await pollWhileSecondReviewEnds(DEFERRED);
    expect(merges).toEqual([{ url: FIRST, tasks: [] }, { url: SECOND, tasks: ["new-task"] }]);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(second()).toMatchObject({ decision: "merged", followUpTaskId: "new-task" });
  });

  it("is not merged when the follow-up task cannot be made", async () => {
    const { pollWhileSecondReviewEnds, second, merges } = await openReviewer({ canCreateTask: false });
    await pollWhileSecondReviewEnds(DEFERRED);
    expect(merges.map(({ url }) => url)).toEqual([FIRST]);
    expect(second()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("no disk")] });
  });

  it("loses the task of an earlier commit before it is merged with nothing left to do", async () => {
    const { pollWhileSecondReviewEnds, merges, tasks } = await openReviewer({ earlierTask: true });
    await pollWhileSecondReviewEnds(NOTHING_LEFT);
    expect(merges.at(-1)).toEqual({ url: SECOND, tasks: [] });
    expect(tasks.size).toBe(0);
  });
});
