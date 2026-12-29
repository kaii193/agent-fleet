import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProofCheck, PullRequestReview, Task, WorkerSettings } from "@agent-fleet/shared";
import { expect, vi } from "vitest";
import type { OpenPullRequest, PullRequestSource, SquashMerge } from "../../src/pr-reviewer.ts";
import { systemLandingGit } from "../../src/task-landing.ts";
import { createRepository, git } from "./done-elsewhere.ts";
import { createFleetIn, createStateWithTasks } from "./fleet.ts";

const URL = "https://fake.invalid/pr/1";
const WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const STOPPED_ON_OLDER_COMMIT: Partial<Task> = {
  id: "shop-task",
  title: "Thêm giỏ hàng",
  stage: "failed",
  isStoppedByPerson: true,
  isChecked: true,
  reviewVerdict: "blocking",
  landings: [{ projectId: "p1", branch: "cart", prUrl: URL, autoMerge: false, state: "open", note: null, agentHead: "sha-of-task" }],
};

export const WAIT = { timeout: 20_000 };
export const TOTAL_CRITERION = "Khách thấy tổng tiền — Proof: `pnpm test cart`";
export const DISCOUNT_CRITERION = "Khách thấy giảm giá — Proof: `pnpm test discount`";

export function proofCheckOf(criterion: string, strength: ProofCheck["strength"]): ProofCheck {
  return { criterion, strength, command: "pnpm test cart", detail: "" };
}

function createBranchWithNewFile(work: string): { shop: string; head: string } {
  const shop = createRepository(work, "shop");
  git(shop, "checkout", "-q", "-b", "cart");
  writeFileSync(join(shop, "cart.ts"), "export const total = 1;\n");
  git(shop, "add", "-A");
  git(shop, "commit", "-q", "-m", "change");
  git(shop, "push", "-q", "origin", "cart");
  return { shop, head: git(shop, "rev-parse", "HEAD") };
}

// What the PR worker decides once CI passed and the agent review cleared a commit newer than the one
// the stopped task pushed. The caller owns the folder `work` and removes it.
export async function decisionAfterReview(work: string, task: Pick<Task, "criteria" | "proofChecks">): Promise<{ review: PullRequestReview; merges: SquashMerge[] }> {
  const { shop, head } = createBranchWithNewFile(work);
  const seeded = await createStateWithTasks(join(work, "tasks"), [{ ...STOPPED_ON_OLDER_COMMIT, ...task }]);
  const state = { ...seeded, projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })) };
  const merges: SquashMerge[] = [];
  const onGitHub: OpenPullRequest = { number: 1, title: "Thêm giỏ hàng", url: URL, body: "", headRef: "cart", headSha: head, baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: ["src/cart.ts"] };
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
  writeFileSync(reportPath, "# Review\n\n## Important\nNone\n\nSummary: Ổn.\nVerdict: clear\n");
  reviewRun()?.succeed();
  const review = () => orchestrator.listPullRequestReviews()[0] as PullRequestReview;
  await vi.waitFor(() => expect(review().reviewRunId).toBeNull(), WAIT);
  await orchestrator.reviewPullRequestsNow(undefined);
  return { review: review(), merges };
}
