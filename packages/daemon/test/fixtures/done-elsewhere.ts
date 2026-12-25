import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepositorySettings, Task, TaskLanding } from "@agent-fleet/shared";
import { expect, vi } from "vitest";
import type { OpenPullRequest, PullRequestSource } from "../../src/pr-reviewer.ts";
import { systemLandingGit, type PullRequestState } from "../../src/task-landing.ts";
import { deleteRunWorktree } from "../../src/worktree-cleanup.ts";
import { prepareRunWorktree } from "../../src/worktree-prep.ts";
import { createFleetIn, createStateWithTasks, settle } from "./fleet.ts";

export const EARLIER_URL = "https://example.invalid/shop/pull/1";
export const LATER_URL = "https://example.invalid/shop/pull/2";
export const SAME_REPOSITORY_URL = "https://example.invalid/Shop/pull/9";
export const ON_TARGET_URL = "https://example.invalid/shop/pull/10";
export const OTHER_REPOSITORY_URL = "https://example.invalid/billing/pull/7";
export const CLOSED_AT = "2026-12-23T00:00:00.000Z";
export const RELEASE_BRANCH = "release-1";
export const WORKFLOW_LENGTH = 2;
const OLD_REASON = "The earlier pull request was closed";
const WORKER_INTERVAL_MINUTES = 60;

export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function commitFile(repo: string, name: string): string {
  writeFileSync(join(repo, name), `${name}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `add ${name}`);
  return git(repo, "rev-parse", "HEAD");
}

export function createWorkFolder(): string {
  return mkdtempSync(join(tmpdir(), "agent-fleet-elsewhere-"));
}

export function createRepository(root: string, name: string): string {
  const repo = join(root, name);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, `${name}.git`)]);
  execFileSync("git", ["clone", "-q", join(root, `${name}.git`), repo], { stdio: "ignore" });
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "checkout", "-q", "-b", "main");
  commitFile(repo, `${name}.txt`);
  git(repo, "push", "-q", "origin", "main");
  return repo;
}

export function createBranch(repo: string, name: string): string {
  git(repo, "checkout", "-q", "-b", name);
  const head = commitFile(repo, `${name}.txt`);
  git(repo, "push", "-q", "origin", name);
  return head;
}

export function createStackMergedIntoRelease(repo: string): { earlierHead: string; mergedIntoRelease: string } {
  const earlierHead = createBranch(repo, "earlier");
  createBranch(repo, "later");
  git(repo, "checkout", "-q", "earlier");
  return { earlierHead, mergedIntoRelease: createBranch(repo, RELEASE_BRANCH) };
}

export function squashReleaseIntoMain(repo: string): string {
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--squash", RELEASE_BRANCH);
  git(repo, "commit", "-q", "-m", `squash ${RELEASE_BRANCH}`);
  git(repo, "push", "-q", "origin", "main");
  return git(repo, "rev-parse", "HEAD");
}

export const landingOf = (branch: string, prUrl: string, state: TaskLanding["state"]): TaskLanding => ({ projectId: "p1", branch, prUrl, autoMerge: false, state, note: null });
export const stackOf = (closedAt: string | null, head: string | null = null): Task["stack"] => ({ taskId: "earlier", prUrl: EARLIER_URL, branch: "earlier", head, closedAt });
export const stoppedLater = (): Partial<Task> => ({ stage: "failed", needsPerson: OLD_REASON, failureReason: OLD_REASON, isStoppedByPerson: true, stack: stackOf(CLOSED_AT) });
export const describeStop = ({ stage, needsPerson }: Task): string => `stage: ${stage}, needsPerson: ${needsPerson}`;

export function createPullRequestSource(listMine: () => Promise<OpenPullRequest[]>): PullRequestSource {
  return {
    listMine,
    failureLog: async () => "",
    squashMerge: async () => undefined,
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
}

export interface Scenario {
  root: string;
  shop: string;
  later: Partial<Task>;
  mergeCommits: Record<string, string>;
  states?: Record<string, PullRequestState>;
  bases?: Record<string, string>;
  baseError?: Error;
  settings?: Partial<RepositorySettings>;
  watched?: () => Promise<OpenPullRequest[]>;
}

export async function createScenario({ root, shop, later, mergeCommits, states = {}, bases = {}, baseError, settings = {}, watched }: Scenario) {
  const known: Record<string, PullRequestState> = { [EARLIER_URL]: "CLOSED", [LATER_URL]: "OPEN", [OTHER_REPOSITORY_URL]: "MERGED", [SAME_REPOSITORY_URL]: "MERGED", [ON_TARGET_URL]: "MERGED", ...states };
  const tasksRoot = join(root, "tasks");
  const seeded = await createStateWithTasks(tasksRoot, [
    { id: "earlier", title: "Thêm giỏ hàng", stage: "failed", landings: [landingOf("earlier", EARLIER_URL, "closed")] },
    { id: "later", title: "Thanh toán", dependsOn: ["earlier"], stepIndex: WORKFLOW_LENGTH, landings: [landingOf("later", LATER_URL, "open")], ...later },
  ]);
  const state = {
    ...seeded,
    projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })),
    repositorySettings: seeded.repositorySettings.map((current) => ({ ...current, ...settings })),
  };
  const setPullRequestBase = vi.fn(async () => undefined);
  const enableAutoMerge = vi.fn(async () => undefined);
  const { orchestrator } = await createFleetIn(tasksRoot, {
    store: { load: async () => state, save: async () => undefined },
    prepareWorktree: prepareRunWorktree,
    deleteWorktree: deleteRunWorktree,
    ...(watched ? { pullRequests: { source: createPullRequestSource(watched), intervalMinutes: WORKER_INTERVAL_MINUTES, dataDir: root } } : {}),
    landingGit: {
      ...systemLandingGit,
      pullRequestState: async (_repoPath, url) => known[url] ?? "OPEN",
      pullRequestBase: async (_repoPath, url) => {
        if (baseError) throw baseError;
        return bases[url] ?? null;
      },
      mergeCommitOf: async (_repoPath, url) => mergeCommits[url] ?? null,
      setPullRequestBase,
      enableAutoMerge,
      pullRequestFacts: async () => ({ setupTodos: [], isDraft: false, mergeable: "UNKNOWN", checks: "none", failingChecks: [] }),
    },
  });
  const taskOf = (taskId: string): Task => {
    const task = orchestrator.listTasks().find((candidate) => candidate.id === taskId);
    if (!task) throw new Error(`The task ${taskId} is gone`);
    return task;
  };
  const waitUntilIdle = async () => {
    await vi.waitFor(() => expect(orchestrator.getUpdateReadiness().isIdle).toBe(true), { timeout: 20_000 });
    await settle();
  };
  return {
    orchestrator,
    known,
    setPullRequestBase,
    enableAutoMerge,
    laterTask: () => taskOf("later"),
    earlierTask: () => taskOf("earlier"),
    waitUntilIdle,
    resumeLater: () => orchestrator.startTasks(["later"]).then(() => "Resume was accepted", (error: Error) => error.message),
    runSchedulerTick: async () => {
      orchestrator.pumpTasks();
      await waitUntilIdle();
    },
  };
}
