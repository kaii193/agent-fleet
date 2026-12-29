import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { suspectTodoOf, withHeadChanges, type PullRequestReview, type Run } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFTEST_CHANGE_RULES, PullRequestReviewer, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";
import { expectStuckColumnNamed } from "./fixtures/stuck-column-name.ts";

const FILES_THAT_WERE_IN_CONFLICT = ["README.md", "packages/daemon/src/pr-reviewer.ts"];
const CONFLICT_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})/m;
const CONFTEST = "tests/conftest.py";
const CONFTEST_LINE = `shop: \`${CONFTEST}\` (CI or test config changed)`;
const CONFTEST_BOX = suspectTodoOf(CONFTEST_LINE);
const PYTEST_INI_LINE = "shop: `pytest.ini` (CI or test config changed)";
const USAGE_LIMIT = "Agent review failed: Claude usage limit reached; agents wait until 11:01:00 PM";
const CRASHED = "Agent review failed: claude crashed";
const HEAD_CHANGES = { sha: "sha-1", baseRef: "main", lines: [CONFTEST_LINE] };
const CONFIRMED = `# Review\n\n## Important\nNone\n\n## Manual checks done\n- ${CONFTEST_BOX}\n  Only a fixture was added.\n\nSummary: Ổn.\nVerdict: clear\n`;

const textOf = (file: string) => readFile(new URL(`../../../${file}`, import.meta.url), "utf8");
const pullRequest = (number: number): OpenPullRequest => ({ number, title: `Change ${number}`, url: `https://fake.invalid/pr/${number}`, body: `## Cần người làm\n\n- [ ] ${CONFTEST_BOX}\n`, headRef: `feat/pr-${number}`, headSha: `sha-${number}`, baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: [CONFTEST] });

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-fix-pr-27-"));
});
afterEach(() => removeFolder(dataDir));

function savePullRequestOne(changes: Partial<PullRequestReview>): void {
  const { body: _body, files: _files, ...known } = pullRequest(1);
  const saved = { ...known, id: "p1#1", projectId: "p1", repository: "shop", protectedPaths: [], manualChecks: [CONFTEST_BOX], reviewedSha: "sha-1", reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "blocked", reasons: [], checkedAt: "", headChanges: HEAD_CHANGES, ...changes };
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify([saved]));
}

function openWorker(numbers: readonly number[]) {
  const open = new Map(numbers.map((number) => [number, pullRequest(number)]));
  const runs = new Map<string, Run>();
  const prompts: string[] = [];
  const merged: string[] = [];
  const headReads: string[] = [];
  const unexpected = async () => Promise.reject(new Error("No fix task is expected"));
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async ({ prompt }) => {
      const run = { id: `run-${runs.size + 1}`, status: "running" } as Run;
      runs.set(run.id, run);
      prompts.push(prompt);
      return run;
    },
    findRun: (runId) => runs.get(runId),
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => [],
    fixTaskStandingOf: () => ({ isRunning: false, stop: null }),
    verificationOfPullRequest: () => [],
    readHeadChanges: async ({ headSha }) => {
      headReads.push(headSha);
      return [CONFTEST_LINE];
    },
    suspectChangesOf: (_url, atHead) => ({ lines: [...atHead], mayAgentConfirm: true }),
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask: unexpected,
    writeFixTask: unexpected,
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pytest"],
    filesOnBranch: async () => [CONFTEST],
    fixTaskGaps: () => [],
    maxParallelReviews: () => 9,
    notify: () => undefined,
    reportError: (message, error) => {
      throw new Error(message, { cause: error });
    },
    now: () => new Date("2026-12-29T08:00:00.000Z"),
  };
  const source: PullRequestSource = {
    listMine: async () => [...open.values()],
    failureLog: async () => "",
    squashMerge: async (_repoPath, { url }) => {
      merged.push(url);
      open.delete(Number(url.split("/").pop()));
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
    const { reviewRunId, reviewPath } = review(number) ?? {};
    const run = runs.get(reviewRunId ?? "");
    if (!run || !reviewPath) throw new Error(`No review of #${number} is running`);
    mkdirSync(dirname(reviewPath), { recursive: true });
    writeFileSync(reviewPath, report);
    const ended = { ...run, status: "succeeded", startedAt: null, finishedAt: null, failureReason: null, totalCostUsd: 1 } as Run;
    runs.set(ended.id, ended);
    await reviewer.onRunFinished(ended);
  };
  return { reviewer, review, endReview, prompts, merged, headReads };
}

describe("the files that were in conflict", () => {
  it.each(FILES_THAT_WERE_IN_CONFLICT)("have no conflict marker left in %s", async (file) => {
    expect(await textOf(file)).not.toMatch(CONFLICT_MARKER);
  });

  it.each(["PR chỉ sửa file test cũ hoặc `conftest.py` (ngoài `.github/`) thì agent review", "đang chặn mà chưa có task sửa nào"])("keep in the README what either side wrote: %s", async (sentence) => {
    expect(await textOf("README.md")).toContain(sentence);
  });

  it("name the stuck column in the README as the app does", async () => {
    expectStuckColumnNamed(await textOf("packages/app/src/renderer/src/board-groups.ts"), await textOf("README.md"));
  });
});

describe("a saved review, once the daemon starts again", () => {
  const CUT_OFF = { reviewRunId: null, reviewedSha: null, reviewError: null };
  it.each<[string, Partial<PullRequestReview>, Partial<PullRequestReview>]>([
    ["read by the old conftest.py rules and cut off by the usage limit, forgets both", { reviewError: USAGE_LIMIT }, { headChanges: null, ...CUT_OFF }],
    ["only read by the old conftest.py rules, forgets only what it read", { reviewError: CRASHED }, { headChanges: null, reviewedSha: "sha-1", reviewError: CRASHED }],
    ["only cut off by the usage limit, forgets only the review", { reviewError: USAGE_LIMIT, knowsConftestRules: true }, { headChanges: HEAD_CHANGES, ...CUT_OFF }],
    ["whose run was lost, forgets the review and its error", { reviewError: CRASHED, reviewRunId: "gone", knowsConftestRules: true }, { headChanges: HEAD_CHANGES, ...CUT_OFF }],
    ["with none of these, stays as it was", { reviewError: CRASHED, knowsConftestRules: true }, { headChanges: HEAD_CHANGES, reviewedSha: "sha-1", reviewError: CRASHED }],
  ])("%s", async (_what, saved, expected) => {
    savePullRequestOne(saved);
    const { reviewer, review } = openWorker([1]);
    await reviewer.load();
    expect(review(1)).toMatchObject(expected);
  });

  it("is read and reviewed again at the next check when both held", async () => {
    savePullRequestOne({ reviewError: USAGE_LIMIT });
    const { reviewer, review, prompts, headReads } = openWorker([1]);
    await reviewer.load();
    await reviewer.poll();
    expect(headReads).toEqual(["sha-1"]);
    expect(prompts).toEqual([expect.stringContaining(CONFTEST_CHANGE_RULES)]);
    expect(review(1)).toMatchObject({ decision: "reviewing", knowsConftestRules: true, headChanges: HEAD_CHANGES });
  });
});

describe("what a pull request is held for", () => {
  it("is no longer a conftest.py it put back, but still another test config file", () => {
    expect(withHeadChanges([CONFTEST_LINE, PYTEST_INI_LINE], [], "shop")).toEqual([PYTEST_INI_LINE]);
  });

  it("is still a conftest.py it changes now", () => {
    expect(withHeadChanges([CONFTEST_LINE, PYTEST_INI_LINE], [CONFTEST_LINE], "shop")).toEqual([PYTEST_INI_LINE, CONFTEST_LINE]);
  });
});

it("reviews two pull requests on one conftest.py in turn, the newer one with the conftest.py rules", async () => {
  const { reviewer, review, endReview, prompts, merged } = openWorker([1, 2]);
  await reviewer.poll();
  expect(prompts).toHaveLength(1);
  expect(review(2)).toMatchObject({ decision: "waiting", reasons: [`Chờ pull request #1 xong trước, vì cùng sửa ${CONFTEST}`] });

  await endReview(1, CONFIRMED);
  expect(merged).toEqual(["https://fake.invalid/pr/1"]);
  await reviewer.poll();

  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('pull request #2 "');
  expect(prompts[1]).toContain(CONFTEST_CHANGE_RULES);
  expect(prompts[1]).toContain(`- ${CONFTEST_BOX}`);
});
