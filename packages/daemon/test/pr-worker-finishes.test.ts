import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withHeadChanges, type Run, type Task } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdForSharedFiles, MAX_PULL_REQUEST_COST_USD, PullRequestReviewer, type FixTaskSpec, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { lateRoundRules } from "../src/review-rules.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const POSTING = "app/agents/posting.py";
const urlOf = (number: number) => `https://fake.invalid/pr/${number}`;
const reportOf = (important: string, verdict: string) => `# Review\n\n## Important\n${important}\n\n## Follow-up\nNone\n\nSummary: Xong.\nVerdict: ${verdict}\n`;
const BLOCKING = reportOf("### 1. The price is dropped\n`app/agents/posting.py:4`\n- Failure scenario: a price after a deposit", "blocking");
const CLEAR = reportOf("None", "clear");

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-pr-finishes-"));
});
afterEach(() => removeFolder(dataDir));

interface FleetOptions {
  reviewCostUsd?: number;
  fixCostUsd?: number;
  waitsFor?: (url: string) => string | null;
  isMergeEnabled?: boolean;
}

function openFleet(files: Record<number, string[]>, { reviewCostUsd = 1, fixCostUsd = 3, waitsFor = () => null, isMergeEnabled = true }: FleetOptions = {}) {
  const open = new Map<number, OpenPullRequest>(Object.entries(files).map(([key, changed]) => [Number(key), { number: Number(key), title: `Change ${key}`, url: urlOf(Number(key)), body: "", headRef: `feat/pr-${key}`, headSha: `sha-${key}-1`, baseRef: "dev", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: changed }]));
  const runs = new Map<string, Run>();
  const running: Array<{ number: number; run: Run; prompt: string }> = [];
  const prompts: Array<{ number: number; prompt: string }> = [];
  const fixTasks: Array<{ spec: FixTaskSpec; task: Task }> = [];
  const merged: number[] = [];
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async ({ prompt }) => {
      const run = { id: `run-${runs.size + 1}`, status: "running" } as Run;
      const number = Number(/pull request #(\d+) "/.exec(prompt)?.[1]);
      runs.set(run.id, run);
      running.push({ number, run, prompt });
      prompts.push({ number, prompt });
      return run;
    },
    findRun: (runId) => runs.get(runId),
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => isMergeEnabled,
    testAccountsOf: () => [],
    fixTasksOf: (url) => fixTasks.filter(({ spec }) => spec.url === url).map(({ task }) => task),
    fixTaskStandingOf: (_projectId, taskId) => ({ isRunning: fixTasks.find(({ task }) => task.id === taskId)?.task.stage === "developing", stop: null }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: waitsFor,
    createFixTask: async (spec) => {
      const task = { id: `fix-${fixTasks.length + 1}`, title: spec.title, stage: "developing", homeProjectId: "p1", landings: [], spent: { costUsd: 0 } } as unknown as Task;
      fixTasks.push({ spec, task });
      return task;
    },
    writeFixTask: async () => null,
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pytest -q"],
    filesOnBranch: async () => [POSTING],
    fixTaskGaps: () => [],
    maxParallelReviews: () => 9,
    notify: () => undefined,
    reportError: (message, error) => {
      throw new Error(message, { cause: error });
    },
    now: () => new Date("2026-12-29T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    // GitHub lists the newest first.
    listMine: async () => [...open.values()].sort((left, right) => right.number - left.number),
    failureLog: async () => "one test failed",
    squashMerge: async (_repoPath, { url }) => {
      const number = Number(url.split("/").pop());
      open.delete(number);
      merged.push(number);
    },
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  const review = (number: number) => reviewer.list().find((candidate) => candidate.number === number);
  const endReview = async (number: number, report: string) => {
    const index = running.findIndex((entry) => entry.number === number);
    const [entry] = running.splice(index, 1);
    const path = review(number)?.reviewPath;
    if (index === -1 || !entry || !path) throw new Error(`No review of #${number} is running`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, report);
    const ended = { ...entry.run, status: "succeeded", startedAt: null, finishedAt: null, failureReason: null, totalCostUsd: reviewCostUsd } as Run;
    runs.set(ended.id, ended);
    await reviewer.onRunFinished(ended);
  };
  const breakReview = async (number: number, failureReason: string) => {
    const [entry] = running.splice(running.findIndex((candidate) => candidate.number === number), 1);
    if (!entry) throw new Error(`No review of #${number} is running`);
    const ended = { ...entry.run, status: "failed", startedAt: null, finishedAt: null, failureReason, totalCostUsd: 0 } as Run;
    runs.set(ended.id, ended);
    await reviewer.onRunFinished(ended);
  };
  const change = (number: number, changes: Partial<OpenPullRequest>) => {
    const current = open.get(number);
    if (current) open.set(number, { ...current, ...changes });
  };
  const pushFix = async (number: number) => {
    const last = fixTasks.findLast(({ spec }) => spec.url === urlOf(number));
    if (!last) throw new Error(`No fix task of #${number}`);
    Object.assign(last.task, { stage: "done", spent: { costUsd: fixCostUsd } });
    change(number, { headSha: `sha-${number}-${fixTasks.length + 1}` });
    await reviewer.poll();
  };
  return { reviewer, review, endReview, breakReview, pushFix, change, running: () => running.map(({ number }) => number).sort((left, right) => left - right), prompts, fixTasks, merged };
}

describe("a pull request whose review keeps finding something", () => {
  it("gets one fix, is reviewed by the late rules, and then goes to a person instead of around again", async () => {
    const fleet = openFleet({ 114: [POSTING] });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    expect(fleet.fixTasks).toHaveLength(1);

    await fleet.pushFix(114);
    expect(fleet.prompts.at(-1)?.prompt).toContain("only a severe finding blocks the merge");
    await fleet.endReview(114, BLOCKING);
    for (let again = 0; again < 3; again++) await fleet.reviewer.poll();

    expect(fleet.review(114)).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("đã thử 1 task sửa"), expect.any(String)] });
    expect(fleet.fixTasks).toHaveLength(1);
    expect(fleet.prompts).toHaveLength(2);
  });

  it("merges by itself when nothing severe is left after the fix", async () => {
    const fleet = openFleet({ 114: [POSTING] });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    await fleet.pushFix(114);
    await fleet.endReview(114, CLEAR);
    expect(fleet.merged).toEqual([114]);
  });

  it("still gets a conflict resolved after its one fix of the review", async () => {
    const fleet = openFleet({ 114: [POSTING] });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    fleet.change(114, { mergeable: "CONFLICTING" });
    await fleet.pushFix(114);
    expect(fleet.fixTasks.map(({ spec }) => spec.mergeBase)).toEqual([null, "dev"]);
  });
});

describe("a review whose run breaks off", () => {
  it("starts again by itself, as often as the usage limit cuts it off", async () => {
    const fleet = openFleet({ 116: [POSTING] });
    await fleet.reviewer.poll();
    for (let limit = 0; limit < 4; limit++) {
      await fleet.breakReview(116, "Claude usage limit reached; agents wait until 11:01:00 PM");
      expect(fleet.running()).toEqual([116]);
    }
    await fleet.endReview(116, CLEAR);
    expect(fleet.merged).toEqual([116]);
  });

  it("stops with the reason when it keeps failing for another one", async () => {
    const fleet = openFleet({ 116: [POSTING] });
    await fleet.reviewer.poll();
    for (let failure = 0; failure < 3; failure++) await fleet.breakReview(116, "claude crashed");
    expect(fleet.running()).toEqual([]);
    expect(fleet.review(116)).toMatchObject({ decision: "blocked", reasons: [expect.stringContaining("claude crashed")] });
  });
});

describe("the money one pull request may cost", () => {
  it("leaves a fix only what the reviews before it did not use", async () => {
    const fleet = openFleet({ 114: [POSTING] }, { reviewCostUsd: 4 });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    expect(fleet.fixTasks[0]?.spec.maxCostUsd).toBe(MAX_PULL_REQUEST_COST_USD - 4);
  });

  it("goes to a person with the amount once it is used up", async () => {
    const fleet = openFleet({ 114: [POSTING] }, { reviewCostUsd: 1, fixCostUsd: 14 });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    fleet.change(114, { mergeable: "CONFLICTING" });
    await fleet.pushFix(114);
    expect(fleet.fixTasks).toHaveLength(1);
    expect(fleet.review(114)).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("$15.00"), expect.any(String)] });
  });
});

describe("pull requests that change the same files", () => {
  it("are reviewed and fixed one after another, oldest first, and others go on", async () => {
    const fleet = openFleet({ 114: [POSTING, "docs/worklogs/a.md"], 117: [POSTING], 119: [POSTING], 122: ["app/boost.py", "docs/worklogs/a.md"] });
    await fleet.reviewer.poll();
    expect(fleet.running()).toEqual([114, 122]);
    expect(fleet.review(117)).toMatchObject({ decision: "waiting", reasons: [`Chờ pull request #114 xong trước, vì cùng sửa ${POSTING}`] });

    await fleet.endReview(114, CLEAR);
    expect(fleet.merged).toEqual([114]);
    await fleet.reviewer.poll();
    expect(fleet.running()).toEqual([117, 122]);
  });

  it("do not wait for one that needs a person", async () => {
    const fleet = openFleet({ 114: [POSTING], 117: [POSTING] });
    await fleet.reviewer.poll();
    await fleet.endReview(114, BLOCKING);
    await fleet.pushFix(114);
    await fleet.endReview(114, BLOCKING);
    await fleet.reviewer.poll();
    expect(fleet.review(114)?.decision).toBe("needs-human");
    expect(fleet.running()).toEqual([117]);
  });

  it("do not wait for each other when the older one is built on the newer one", async () => {
    const fleet = openFleet({ 114: [POSTING], 117: [POSTING] }, { waitsFor: (url) => (url === urlOf(114) ? urlOf(117) : null) });
    await fleet.reviewer.poll();
    expect(fleet.running()).toEqual([114, 117]);
  });

  it("are all reviewed when the worker only reviews", async () => {
    const fleet = openFleet({ 114: [POSTING], 117: [POSTING] }, { isMergeEnabled: false });
    await fleet.reviewer.poll();
    expect(fleet.running()).toEqual([114, 117]);
  });

  it("never hold one that is ready to merge or already at work", () => {
    const worksAfter = { number: 114, files: [POSTING] };
    const ready = { decision: "would-merge" as const, reasons: [] };
    const blocked = { decision: "blocked" as const, reasons: [] };
    expect(holdForSharedFiles(ready, { worksAfter, reviewRunId: null })).toBe(ready);
    expect(holdForSharedFiles(blocked, { worksAfter, reviewRunId: null, isFixTaskRunning: true })).toBe(blocked);
    expect(holdForSharedFiles(blocked, { worksAfter, reviewRunId: null }).decision).toBe("waiting");
  });
});

describe("what holds a merge", () => {
  const recorded = "shop: `tests/test_fix_pr_112.py` (existing test changed)";

  it("is not a test file that is new in the pull request, whatever its task recorded", () => {
    expect(withHeadChanges([recorded], [], "shop")).toEqual([]);
    expect(withHeadChanges([recorded], [], "another")).toEqual([recorded]);
  });

  it("is still an old test the pull request changes now, and any other recorded change", () => {
    const config = "shop: `pytest.ini` (CI or test config changed)";
    expect(withHeadChanges([recorded, config], [recorded], "shop")).toEqual([config, recorded]);
  });

  it("is, in a late round, not another wording of an earlier finding", () => {
    const rules = lateRoundRules(2, "earlier");
    expect(rules).toContain("Another input or wording that reaches the same code as an earlier finding is a new finding");
    expect(rules).toContain("a wrong price or amount of money is shown or saved");
    expect(rules).not.toContain("an Important finding of an earlier review is still not fixed");
  });
});
