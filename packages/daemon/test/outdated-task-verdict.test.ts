import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PullRequestReview, Task, WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenPullRequest, PullRequestSource, SquashMerge } from "../src/pr-reviewer.ts";
import { isVerdictOutdated } from "../src/task-coordinator.ts";
import { systemLandingGit } from "../src/task-landing.ts";
import { createRepository, git } from "./fixtures/done-elsewhere.ts";
import { createFleetIn, createStateWithTasks } from "./fixtures/fleet.ts";

const URL = "https://fake.invalid/pr/1";
const CRITERION = "Khách thấy tổng tiền — Proof: `pnpm test cart`";
const TASK_HEAD = "sha-of-task";
const WAIT = { timeout: 20_000 };
const WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const landingAt = (agentHead: string | null): Task["landings"] => [{ projectId: "p1", branch: "cart", prUrl: URL, autoMerge: false, state: "open", note: null, agentHead }];
const STOPPED: Partial<Task> = {
  id: "shop-task",
  title: "Thêm giỏ hàng",
  stage: "failed",
  isStoppedByPerson: true,
  isChecked: true,
  criteria: [CRITERION],
  reviewVerdict: "blocking",
  proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "pnpm test cart", detail: "" }],
  landings: landingAt(TASK_HEAD),
};

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-outdated-verdict-"));
});
afterEach(() => vi.waitFor(() => rmSync(work, { recursive: true, force: true }), WAIT));

interface Given {
  task?: (head: string) => Partial<Task>;
  listed?: Partial<OpenPullRequest>;
  verdict?: string;
}

function createBranchWithNewFile(): { shop: string; head: string } {
  const shop = createRepository(work, "shop");
  git(shop, "checkout", "-q", "-b", "cart");
  writeFileSync(join(shop, "cart.ts"), "export const total = 1;\n");
  git(shop, "add", "-A");
  git(shop, "commit", "-q", "-m", "change");
  git(shop, "push", "-q", "origin", "cart");
  return { shop, head: git(shop, "rev-parse", "HEAD") };
}

async function decisionAfterReview({ task = () => ({}), listed = {}, verdict = "clear" }: Given): Promise<{ review: PullRequestReview; merges: SquashMerge[] }> {
  const { shop, head } = createBranchWithNewFile();
  const seeded = await createStateWithTasks(join(work, "tasks"), [{ ...STOPPED, ...task(head) }]);
  const state = { ...seeded, projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })) };
  const merges: SquashMerge[] = [];
  const onGitHub: OpenPullRequest = { number: 1, title: "Thêm giỏ hàng", url: URL, body: "", headRef: "cart", headSha: head, baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: ["src/cart.ts"], ...listed };
  const source: PullRequestSource = {
    listMine: async () => [{ ...onGitHub }],
    failureLog: async () => "",
    squashMerge: async (_repoPath, merge) => void merges.push(merge),
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const { orchestrator, started } = await createFleetIn(join(work, "tasks"), { store: { load: async () => state, save: async () => undefined }, pullRequests: { source, intervalMinutes: 0, dataDir: work }, landingGit: { fetchTarget: systemLandingGit.fetchTarget }, maxConcurrentRuns: 2 });
  await orchestrator.saveWorkerSettings(WORKER);
  await orchestrator.reviewPullRequestsNow(undefined);
  const reviewRun = () => started.find(({ input }) => input.prompt.includes("You review GitHub pull request"));
  await vi.waitFor(() => expect(reviewRun()).toBeDefined(), WAIT);
  const reportPath = /Write your report to exactly (.+?\.md)\./.exec(reviewRun()?.input.prompt ?? "")?.[1] ?? "";
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `# Review\n\n## Important\nNone\n\nSummary: Ổn.\nVerdict: ${verdict}\n`);
  reviewRun()?.succeed();
  const review = () => orchestrator.listPullRequestReviews()[0] as PullRequestReview;
  await vi.waitFor(() => expect(review().reviewRunId).toBeNull(), WAIT);
  await orchestrator.reviewPullRequestsNow(undefined);
  return { review: review(), merges };
}

describe("a blocking result of the task that opened the pull request", () => {
  it("does not hold a newer commit that CI passed and the review cleared", async () => {
    const { review, merges } = await decisionAfterReview({});

    expect(review.reasons.join()).not.toContain("Kết quả kiểm chưa đạt");
    expect(merges).toHaveLength(1);
  });

  it.each<[string, (head: string) => Partial<Task>]>([
    ["the commit is the one the task pushed", (head) => ({ landings: landingAt(head) })],
    ["the commit the task pushed is not known", () => ({ landings: landingAt(null) })],
    ["no agent ever checked the task", () => ({ reviewVerdict: null })],
  ])("still holds the merge when %s", async (_name, task) => {
    const { review, merges } = await decisionAfterReview({ task });

    expect(review.reasons).toEqual([expect.stringMatching(/Kết quả kiểm chưa đạt|Chưa có agent nào kiểm/), "Cần bạn xem rồi merge"]);
    expect(merges).toEqual([]);
  });

  it("still counts while the task is at work", () => {
    const task = STOPPED as Task;

    expect(isVerdictOutdated(task, URL, "sha-newer", false)).toBe(true);
    expect(isVerdictOutdated(task, URL, "sha-newer", true)).toBe(false);
  });

  it("leaves the task's other reasons in place", async () => {
    const { review, merges } = await decisionAfterReview({ task: () => ({ proofChecks: [{ criterion: CRITERION, strength: "failed", command: "pnpm test cart", detail: "" }] }) });

    expect(review.reasons).toEqual(["1 tiêu chí chạy lại không đạt", "Cần bạn xem rồi merge"]);
    expect(merges).toEqual([]);
  });

  it("holds the merge when no CI ran on the newer commit", async () => {
    const { merges } = await decisionAfterReview({ listed: { checks: "none" } });

    expect(merges).toEqual([]);
  });

  it("holds the merge when the review blocks the newer commit", async () => {
    const { merges } = await decisionAfterReview({ verdict: "blocking" });

    expect(merges).toEqual([]);
  });
});
