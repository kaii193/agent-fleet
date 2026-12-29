import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixTaskStandingOf, handoverGapOf, standingOf, type PullRequestReview, type Task, type UnfixableCode, type WorkerInfo } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WrittenFixTask } from "../src/fix-task-writer.ts";
import { MAX_PULL_REQUEST_COST_USD, PullRequestReviewer, type OpenPullRequest, type PullRequestReviewerHost, type PullRequestSource } from "../src/pr-reviewer.ts";
import { TaskError } from "../src/task-coordinator.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const URL = "https://fake.invalid/pr/25";
const NOW = "2026-12-29T08:00:00.000Z";
const MISSING_SECRET = "thiếu secret DEPLOY_KEY, cần chủ repo thêm";
const WORKER: WorkerInfo = { id: "pr-reviewer", kind: "pull-requests", name: "PR Reviewer Worker", team: "", description: "", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 5, agentId: null, maxParallelReviews: 1, lastCheckedAt: NOW, activeReviews: [], isRunning: false };
const CAN_FIX: WrittenFixTask = { canFix: true, blocker: null, title: "Fix CI", description: "Repair the price.", goal: null };
const CANNOT_FIX: WrittenFixTask = { ...CAN_FIX, canFix: false, blocker: MISSING_SECRET };
interface FleetAnswers {
  write: WrittenFixTask;
  onCreate: () => void;
}

const refuseTask = (): never => {
  throw new TaskError("no developer may work here");
};

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-fleet-pr-blocker-"));
});
afterEach(() => removeFolder(dataDir));

function openFleet() {
  const pullRequest: OpenPullRequest = { number: 25, title: "Add a price", url: URL, body: "", headRef: "feat/price", headSha: "sha-1", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["deploy"], files: ["src/price.ts"] };
  const fixTasks: Task[] = [];
  const answers: FleetAnswers = { write: CAN_FIX, onCreate: () => undefined };
  const host: PullRequestReviewerHost = {
    repositories: () => [{ projectId: "p1", name: "shop", repoPath: "C:/repos/shop" }],
    startReviewRun: async () => Promise.reject(new Error("No review is expected while CI fails")),
    findRun: () => undefined,
    removeRunWorktree: async () => undefined,
    isEnabled: () => true,
    isMergeEnabled: () => true,
    testAccountsOf: () => [],
    fixTasksOf: () => fixTasks,
    fixTaskStandingOf: (_projectId, taskId) => fixTaskStandingOf({ taskId, task: fixTasks.find((task) => task.id === taskId), rescuerActs: true }),
    verificationOfPullRequest: () => null,
    bodyRead: async () => undefined,
    waitsForPullRequest: () => null,
    createFixTask: async ({ title, description }) => {
      answers.onCreate();
      const createdAt = new Date(Date.parse("2026-12-29T06:00:00.000Z") + fixTasks.length * 60_000).toISOString();
      const task = { id: `fix-${fixTasks.length + 1}`, title, description, goal: null, stage: "developing", homeProjectId: "p1", landings: [], questions: [], steps: [], needsPerson: null, spent: { costUsd: 0 }, createdAt, updatedAt: createdAt } as unknown as Task;
      fixTasks.push(task);
      return task;
    },
    writeFixTask: async () => answers.write,
    rewriteFixTask: async () => Promise.reject(new Error("No second text is expected")),
    closeRefusedFixTask: async (taskId) => void Object.assign(fixTasks.find((task) => task.id === taskId) ?? {}, { stage: "rejected", handoverGaps: undefined }),
    developerCommandsOf: () => ["*"],
    checkCommandsOf: () => ["pnpm test"],
    filesOnBranch: async () => ["src/price.ts"],
    fixTaskGaps: () => [],
    maxParallelReviews: () => 1,
    notify: () => undefined,
    reportError: () => undefined,
    now: () => new Date(NOW),
  };
  const source: PullRequestSource = {
    listMine: async () => [{ ...pullRequest }],
    failureLog: async () => "DEPLOY_KEY is not set",
    squashMerge: async () => Promise.reject(new Error("No merge is expected")),
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const reviewer = new PullRequestReviewer(host, source, dataDir);
  const review = (): PullRequestReview => {
    const [found] = reviewer.list();
    if (!found) throw new Error("The review is gone");
    return found;
  };
  const standing = () => standingOf({ url: URL, projectId: "p1", review: review(), landing: null, worker: WORKER, fixTasks, rescuerActs: true });
  // One fix of a conflict ends well, and CI fails on the commit it pushed.
  const pushFix = async (costUsd: number) => {
    Object.assign(fixTasks.at(-1) ?? {}, { stage: "done", spent: { costUsd } });
    Object.assign(pullRequest, { headSha: `sha-${fixTasks.length + 1}`, mergeable: "MERGEABLE" });
    await reviewer.poll();
  };
  const print = (title: string) => console.log(`${title}\n  earlier fix tasks: ${fixTasks.map((task) => task.stage).join(", ")}\n  stored: unfixableCode=${review().unfixableCode}, unfixableReason=${review().unfixableReason}\n  standing: ${standing().kind}`);
  return { reviewer, answers, pullRequest, fixTasks, review, standing, pushFix, print };
}

async function afterConflictFix(answer: Partial<FleetAnswers>, costUsd = 1) {
  const fleet = openFleet();
  fleet.pullRequest.mergeable = "CONFLICTING";
  await fleet.reviewer.poll();
  expect(fleet.fixTasks).toHaveLength(1);
  Object.assign(fleet.answers, answer);
  await fleet.pushFix(costUsd);
  return fleet;
}

describe("a pull request with failing CI after a fix task that ended done", () => {
  it("needs the person when the worker reports a missing secret", async () => {
    const { review, standing, fixTasks, print } = await afterConflictFix({ write: CANNOT_FIX });
    print("Missing secret:");

    expect(fixTasks.map((task) => task.stage)).toEqual(["done"]);
    expect(review()).toMatchObject({ decision: "needs-human", unfixableCode: "blocker", unfixableReason: MISSING_SECRET });
    expect(standing()).toMatchObject({ kind: "needs-person", action: expect.stringContaining("DEPLOY_KEY") });
  });

  it("is with the agents when they tried enough", async () => {
    const fleet = openFleet();
    await fleet.reviewer.poll();
    await fleet.pushFix(1);
    fleet.print("Tried enough:");

    expect(fleet.review()).toMatchObject({ decision: "needs-human", unfixableCode: "tried-enough" });
    expect(fleet.standing().kind).toBe("agents-stuck");
  });

  it("is with the agents when it cost too much", async () => {
    const { review, standing, print } = await afterConflictFix({}, MAX_PULL_REQUEST_COST_USD);
    print("Cost limit:");

    expect(review()).toMatchObject({ decision: "needs-human", unfixableCode: "cost-limit" });
    expect(standing().kind).toBe("agents-stuck");
  });

  it("needs the person when no fix task could be made", async () => {
    const { review, standing, print } = await afterConflictFix({ onCreate: refuseTask });
    print("Fix task not created:");

    expect(review()).toMatchObject({ decision: "needs-human", unfixableCode: "fix-not-created" });
    expect(standing().kind).toBe("needs-person");
  });

  it("is told apart by the code, whatever the text says", async () => {
    const { review, fixTasks } = await afterConflictFix({ write: CANNOT_FIX });
    const kindWith = (changes: Partial<PullRequestReview>) => standingOf({ url: URL, projectId: "p1", review: { ...review(), ...changes }, landing: null, worker: WORKER, fixTasks, rescuerActs: true }).kind;
    const codes: UnfixableCode[] = ["blocker", "fix-not-created", "tried-enough", "cost-limit"];

    expect(codes.map((unfixableCode) => kindWith({ unfixableCode }))).toEqual(["needs-person", "needs-person", "agents-stuck", "agents-stuck"]);
    expect(kindWith({ unfixableCode: null })).toBe("needs-person");
    expect(kindWith({ fixRequestedSha: "an-older-commit", fixTaskIds: [] })).toBe("agents-stuck");
  });

  it("forgets the blocker once a new commit gets a fix task", async () => {
    const { answers, fixTasks, pullRequest, review, reviewer } = await afterConflictFix({ write: CANNOT_FIX });
    answers.write = CAN_FIX;
    pullRequest.headSha = "sha-with-the-secret";
    await reviewer.poll();

    expect(fixTasks).toHaveLength(2);
    expect(review()).toMatchObject({ decision: "blocked", unfixableReason: null, unfixableCode: null });
  });
});

it("stores a blocker found while a refused fix task is written again", async () => {
  const { answers, fixTasks, review, reviewer } = openFleet();
  await reviewer.poll();
  const gap = handoverGapOf({ code: "spec", detail: "Which key?", items: ["Which key?"] });
  Object.assign(fixTasks[0] ?? {}, { stage: "failed", stopKind: "not-ready", handoverGaps: [gap] });
  answers.write = CANNOT_FIX;
  await reviewer.poll();

  expect(fixTasks[0]?.stage).toBe("rejected");
  expect(review()).toMatchObject({ unfixableCode: "blocker", unfixableReason: MISSING_SECRET });
});

it("loads the code it saved, and a file saved before there was one", async () => {
  const { fixTasks, review } = await afterConflictFix({ write: CANNOT_FIX });
  const path = join(dataDir, "pr-reviews.json");
  const saved = JSON.parse(readFileSync(path, "utf8")) as PullRequestReview[];
  expect(saved).toMatchObject([{ unfixableCode: "blocker", reportedFixTaskId: "fix-1" }]);
  writeFileSync(path, JSON.stringify(saved.map(({ unfixableCode: _code, reportedFixTaskId: _reported, ...older }) => older)));

  const again = openFleet();
  again.fixTasks.push(...fixTasks);
  await again.reviewer.load();

  expect(again.review()).toMatchObject({ id: review().id, unfixableReason: MISSING_SECRET });
  expect(again.review().unfixableCode ?? null).toBeNull();
  expect(again.standing().kind).toBe("needs-person");
});
