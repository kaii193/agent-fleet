import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenPullRequest, PullRequestSource } from "../src/pr-reviewer.ts";
import { createFleetIn, settle, WAIT } from "./fixtures/fleet.ts";

const STOPPED = "Không agent nào đang sửa";
const WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const pullRequestOf = (number: number): OpenPullRequest => ({ number, title: `Change ${number}`, url: `https://fake.invalid/pr/${number}`, body: "", headRef: `feat/${number}`, headSha: `sha-${number}`, baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: [`src/a-${number}.ts`] });

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-worker-off-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

interface GitHubCall {
  method: keyof PullRequestSource;
  number: number | null;
  body: string;
}

function recordingSource(pullRequests: OpenPullRequest[], calls: GitHubCall[], beforeComment: () => Promise<void>): PullRequestSource {
  const record = (method: keyof PullRequestSource, number: number | null = null, body = "") => void calls.push({ method, number, body });
  return {
    listMine: async () => (record("listMine"), pullRequests),
    failureLog: async (_repoPath, number) => (record("failureLog", number), "test failed"),
    squashMerge: async () => record("squashMerge"),
    upsertStatusComment: async (_repoPath, number, body) => {
      record("upsertStatusComment", number, body);
      await beforeComment();
    },
    readBody: async () => (record("readBody"), { body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => (record("writeBody"), body),
    writeDiff: async (_repoPath, number) => record("writeDiff", number),
    fetchHead: async (_repoPath, number) => record("fetchHead", number),
  };
}

async function fleetFixing(numbers: number[]) {
  const calls: GitHubCall[] = [];
  const comment = { before: async () => undefined as void };
  const source = recordingSource(numbers.map(pullRequestOf), calls, () => comment.before());
  const fleet = await createFleetIn(join(work, "tasks"), { pullRequests: { source, intervalMinutes: 0, dataDir: work } });
  const { orchestrator, started, notifications } = fleet;
  await orchestrator.saveWorkerSettings(WORKER);
  await orchestrator.reviewPullRequestsNow(undefined);
  await vi.waitFor(() => expect(started).toHaveLength(numbers.length), WAIT);
  await settle();
  calls.length = 0;
  notifications.length = 0;
  const fixTaskIds = numbers.map((number) => orchestrator.listTasks().find((task) => task.fixesPullRequest?.url === pullRequestOf(number).url)?.id ?? "");
  const reviewOf = (number: number) => orchestrator.listPullRequestReviews().find((review) => review.number === number);
  return { ...fleet, calls, comment, fixTaskIds, reviewOf };
}

describe("a fix task that stops", () => {
  it("makes no GitHub call after the PR Reviewer Worker was turned off, while the app shows the new state", async () => {
    const { orchestrator, calls, notifications, fixTaskIds, reviewOf } = await fleetFixing([1]);
    expect(reviewOf(1)?.decision).toBe("blocked");
    await orchestrator.saveWorkerSettings({ ...WORKER, isEnabled: false });
    calls.length = 0;

    await orchestrator.stopTasks(fixTaskIds);
    await vi.waitFor(() => expect(reviewOf(1)?.decision).toBe("needs-human"), WAIT);
    await settle();

    expect(calls).toEqual([]);
    expect(reviewOf(1)?.reasons[0]).toContain(STOPPED);
    expect(notifications.some((sent) => sent.notification === "pull-request-reviews-updated")).toBe(true);
  });

  it("updates the status comment with the reason while the worker is on in merge mode", async () => {
    const { orchestrator, calls, fixTaskIds } = await fleetFixing([1]);

    await orchestrator.stopTasks(fixTaskIds);
    await vi.waitFor(() => expect(calls).toHaveLength(1), WAIT);
    await settle();

    expect(calls).toEqual([{ method: "upsertStatusComment", number: 1, body: expect.stringContaining(STOPPED) }]);
  });

  it("does not post the comments that still wait their turn when the worker is turned off", async () => {
    const { orchestrator, calls, comment, fixTaskIds, reviewOf } = await fleetFixing([1, 2]);
    let release: () => void = () => undefined;
    const released = new Promise<void>((done) => {
      release = done;
    });
    comment.before = () => released;

    await orchestrator.stopTasks(fixTaskIds);
    await vi.waitFor(() => expect(calls).toHaveLength(1), WAIT);
    await vi.waitFor(() => expect([1, 2].map((number) => reviewOf(number)?.decision)).toEqual(["needs-human", "needs-human"]), WAIT);
    await orchestrator.saveWorkerSettings({ ...WORKER, isEnabled: false });
    release();
    await settle();

    expect(calls).toHaveLength(1);
  });
});
