import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { openSetupTodos, type LandingPullRequest, type PullRequestChecks } from "@agent-fleet/shared";
import { z } from "zod";
import { GitCommandError, runGit } from "./git.ts";
import { failingCheckNamesOf, summarizeChecks } from "./task-sweep.ts";
import { headerOnly } from "./commit-message.ts";
import { openBoxesOf } from "./person-todo-body.ts";

export class LandingError extends Error {
  override name = "LandingError";
}

// The pull request's title, branch or description breaks the repository's own pull request rules.
// A developer run cannot fix that, so it goes to a person instead of a diagnosis.
export class PullRequestRulesError extends LandingError {
  override name = "PullRequestRulesError";
}

export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

export interface PullRequestInput {
  base: string;
  head: string;
  title: string;
  bodyFile: string;
  draft?: boolean;
}

export interface PullRequestDetails {
  createdAt: string;
  checks: PullRequestChecks;
}

export type PullRequestFacts = Omit<LandingPullRequest, "checkedAt">;

export interface BaseMove {
  commit: string;
  previousBranch: string | null;
  previousHead: string | null;
  message: string;
}

export interface BaseMoveResult {
  conflicted: string[];
  previous: string | null;
}

export interface LandingGit {
  fetchTarget(repoPath: string, targetBranch: string): Promise<string>;
  commitAll(worktreePath: string, message: string, baseCommit: string): Promise<boolean>;
  pushBranch(worktreePath: string, branch: string): Promise<void>;
  createPullRequest(repoPath: string, input: PullRequestInput): Promise<string>;
  createIssue(repoPath: string, title: string, body: string): Promise<number>;
  enableAutoMerge(repoPath: string, prUrl: string, method: string): Promise<void>;
  pullRequestState(repoPath: string, prUrl: string): Promise<PullRequestState>;
  pullRequestDetails(repoPath: string, prUrl: string): Promise<PullRequestDetails>;
  // The commit at the head of the pull request's branch, to tell whether a person added commits.
  pullRequestHead?(repoPath: string, prUrl: string): Promise<string | null>;
  pullRequestBase?(repoPath: string, prUrl: string): Promise<string | null>;
  pullRequestFacts?(repoPath: string, prUrl: string): Promise<PullRequestFacts>;
  ensureRemoteBranch(repoPath: string, branch: string, fromBranch: string): Promise<void>;
  mergeIntoBranch(worktreePath: string, branch: string, message: string): Promise<void>;
  mergeForResolution(worktreePath: string, branch: string, message: string): Promise<string[]>;
  mergeOntoNewBase(worktreePath: string, move: BaseMove): Promise<BaseMoveResult>;
  abortMerge(worktreePath: string): Promise<void>;
  setPullRequestBase(repoPath: string, prUrl: string, base: string): Promise<void>;
  mergeCommitOf(repoPath: string, prUrl: string): Promise<string | null>;
}

const GH_TIMEOUT_MS = 120_000;
const PULL_REQUEST_STATES: Record<string, PullRequestState> = { OPEN: "OPEN", MERGED: "MERGED", CLOSED: "CLOSED" };
const pullRequestDetailsSchema = z.object({
  createdAt: z.string(),
  statusCheckRollup: z.array(z.object({ status: z.string().nullish(), conclusion: z.string().nullish(), state: z.string().nullish() }).loose()).nullish(),
});
const pullRequestFactsSchema = z.object({
  body: z.string().nullish(),
  isDraft: z.boolean(),
  mergeable: z.string().nullish(),
  statusCheckRollup: z.array(z.object({ name: z.string().nullish(), context: z.string().nullish(), status: z.string().nullish(), conclusion: z.string().nullish(), state: z.string().nullish() }).loose()).nullish(),
});
const mergeCommitSchema = z.object({ mergeCommit: z.object({ oid: z.string() }).nullish() });
const MERGE_PUSH_ATTEMPTS = 3;
const COMMIT_TYPES = new Set(["feat", "fix", "refactor", "perf", "test", "docs", "build", "ci", "chore"]);

function ghCommand(): { file: string; prefix: string[] } {
  const configured = process.env.AGENT_FLEET_GH;
  if (configured && /\.(mjs|js)$/.test(configured)) return { file: process.execPath, prefix: [configured] };
  return { file: configured ?? "gh", prefix: [] };
}

export async function isMerging(worktreePath: string): Promise<boolean> {
  return runGit(["rev-parse", "-q", "--verify", "MERGE_HEAD"], worktreePath).then(
    (output) => output.trim().length > 0,
    () => false,
  );
}

export async function isAncestor(worktreePath: string, ancestor: string, descendant: string): Promise<boolean> {
  return runGit(["merge-base", "--is-ancestor", ancestor, descendant], worktreePath).then(
    () => true,
    () => false,
  );
}

async function commonCommit(worktreePath: string, branch: string): Promise<string | null> {
  return runGit(["merge-base", "HEAD", `origin/${branch}`], worktreePath).then(
    (output) => output.trim() || null,
    () => null,
  );
}

async function conflictedFilesIn(worktreePath: string): Promise<string[]> {
  return (await runGit(["-c", "core.quotepath=off", "diff", "--name-only", "--diff-filter=U"], worktreePath)).trim().split("\n").filter(Boolean);
}

async function recordMergedCommit(worktreePath: string, commit: string): Promise<void> {
  const mergeHead = (await runGit(["rev-parse", "--git-path", "MERGE_HEAD"], worktreePath)).trim();
  await writeFile(resolve(worktreePath, mergeHead), `${commit}\n`, "utf8");
}

function runGh(args: readonly string[], cwd: string): Promise<string> {
  const { file, prefix } = ghCommand();
  return new Promise((resolve, reject) => {
    execFile(file, [...prefix, ...args], { cwd, timeout: GH_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new LandingError(`gh ${args.slice(0, 2).join(" ")} failed: ${(stderr || error.message).trim().slice(0, 400)}`));
        return;
      }
      resolve(stdout);
    });
  });
}

async function wrapGit<T>(action: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GitCommandError) throw new LandingError(`${action} failed: ${error.message.slice(0, 400)}`);
    throw error;
  }
}

async function mergeOnce(worktreePath: string, branch: string, message: string, workCommit: string): Promise<boolean> {
  await wrapGit(`git fetch origin ${branch}`, () => runGit(["fetch", "--quiet", "origin", branch], worktreePath));
  await wrapGit(`git checkout origin/${branch}`, () => runGit(["checkout", "--quiet", "--detach", `origin/${branch}`], worktreePath));
  try {
    await runGit(["merge", "--no-ff", "-m", headerOnly(message), workCommit], worktreePath);
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    const conflicted = (await runGit(["diff", "--name-only", "--diff-filter=U"], worktreePath).catch(() => "")).trim().split("\n").filter(Boolean);
    await runGit(["merge", "--abort"], worktreePath).catch(() => "");
    await runGit(["checkout", "--quiet", "--detach", workCommit], worktreePath);
    throw new LandingError(`Merging into ${branch} conflicts in: ${conflicted.join(", ") || error.message.slice(0, 200)}`);
  }
  try {
    await runGit(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], worktreePath);
    return true;
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    await runGit(["checkout", "--quiet", "--detach", workCommit], worktreePath);
    return false;
  }
}

export const systemLandingGit: LandingGit = {
  async fetchTarget(repoPath, targetBranch) {
    await wrapGit(`git fetch origin ${targetBranch}`, () => runGit(["fetch", "--quiet", "origin", targetBranch], repoPath));
    return `origin/${targetBranch}`;
  },
  async commitAll(worktreePath, message, baseCommit) {
    const status = await wrapGit("git status", () => runGit(["status", "--porcelain"], worktreePath));
    if (status.trim() || (await isMerging(worktreePath))) {
      await wrapGit("git add", () => runGit(["add", "--all"], worktreePath));
      await wrapGit("git commit", () => runGit(["commit", "-q", "-m", headerOnly(message)], worktreePath));
    }
    const ahead = await wrapGit("git rev-list", () => runGit(["rev-list", "--count", `${baseCommit}..HEAD`], worktreePath));
    return Number(ahead.trim()) > 0;
  },
  async pushBranch(worktreePath, branch) {
    await wrapGit(`git push ${branch}`, () => runGit(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], worktreePath));
  },
  async createPullRequest(repoPath, input) {
    const output = await runGh(["pr", "create", "--base", input.base, "--head", input.head, "--title", input.title, "--body-file", input.bodyFile, ...(input.draft ? ["--draft"] : [])], repoPath);
    const url = output.trim().split(/\s+/).find((word) => word.startsWith("http"));
    if (!url) throw new LandingError(`gh pr create did not print a pull request URL: ${output.trim().slice(0, 200)}`);
    return url;
  },
  async createIssue(repoPath, title, body) {
    const output = await runGh(["issue", "create", "--title", title, "--body", body], repoPath);
    const issueNumber = /\/issues\/(\d+)/.exec(output)?.[1];
    if (!issueNumber) throw new LandingError(`gh issue create did not print an issue URL: ${output.trim().slice(0, 200)}`);
    return Number(issueNumber);
  },
  async enableAutoMerge(repoPath, prUrl, method) {
    await runGh(["pr", "merge", prUrl, "--auto", `--${method}`], repoPath);
  },
  async pullRequestState(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "state", "--jq", ".state"], repoPath);
    const state = PULL_REQUEST_STATES[output.trim().toUpperCase()];
    if (!state) throw new LandingError(`Unexpected pull request state "${output.trim()}" for ${prUrl}`);
    return state;
  },
  async pullRequestDetails(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "createdAt,statusCheckRollup"], repoPath);
    const parsed = pullRequestDetailsSchema.safeParse(JSON.parse(output));
    if (!parsed.success) throw new LandingError(`Unexpected gh pr view output for ${prUrl}: ${output.slice(0, 200)}`);
    return { createdAt: parsed.data.createdAt, checks: summarizeChecks(parsed.data.statusCheckRollup ?? []) };
  },
  async pullRequestFacts(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "body,isDraft,mergeable,statusCheckRollup"], repoPath);
    const parsed = pullRequestFactsSchema.safeParse(JSON.parse(output));
    if (!parsed.success) throw new LandingError(`Unexpected gh pr view output for ${prUrl}: ${output.slice(0, 200)}`);
    const { body, isDraft, mergeable, statusCheckRollup } = parsed.data;
    const rollup = statusCheckRollup ?? [];
    return { setupTodos: openSetupTodos(openBoxesOf(body ?? ""), []), isDraft, mergeable: mergeable === "MERGEABLE" || mergeable === "CONFLICTING" ? mergeable : "UNKNOWN", checks: summarizeChecks(rollup), failingChecks: failingCheckNamesOf(rollup) };
  },
  async pullRequestHead(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "headRefOid"], repoPath);
    const parsed = z.object({ headRefOid: z.string() }).safeParse(JSON.parse(output));
    return parsed.success ? parsed.data.headRefOid : null;
  },
  async pullRequestBase(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "baseRefName"], repoPath);
    const parsed = z.object({ baseRefName: z.string() }).safeParse(JSON.parse(output));
    return parsed.success ? parsed.data.baseRefName : null;
  },
  async ensureRemoteBranch(repoPath, branch, fromBranch) {
    const existing = await wrapGit(`git ls-remote ${branch}`, () => runGit(["ls-remote", "--heads", "origin", branch], repoPath));
    if (existing.trim()) return;
    await wrapGit(`git fetch origin ${fromBranch}`, () => runGit(["fetch", "--quiet", "origin", fromBranch], repoPath));
    try {
      await runGit(["push", "--quiet", "origin", `refs/remotes/origin/${fromBranch}:refs/heads/${branch}`], repoPath);
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      const createdMeanwhile = await wrapGit(`git ls-remote ${branch}`, () => runGit(["ls-remote", "--heads", "origin", branch], repoPath));
      if (!createdMeanwhile.trim()) throw new LandingError(`git push ${branch} failed: ${error.message.slice(0, 400)}`);
    }
  },
  async mergeForResolution(worktreePath, branch, message) {
    await wrapGit(`git fetch origin ${branch}`, () => runGit(["fetch", "--quiet", "origin", branch], worktreePath));
    // A later round of the same task reuses this worktree: a merge still in progress is the one
    // the agent is resolving, and a branch already merged needs nothing more.
    if (await isMerging(worktreePath)) return [];
    if (await isAncestor(worktreePath, `origin/${branch}`, "HEAD")) return [];
    try {
      await runGit(["merge", "--no-ff", "-m", headerOnly(message), `origin/${branch}`], worktreePath);
      return [];
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      const conflicted = (await runGit(["diff", "--name-only", "--diff-filter=U"], worktreePath)).trim().split("\n").filter(Boolean);
      if (conflicted.length === 0) throw new LandingError(`Merging ${branch} into the worktree failed: ${error.message.slice(0, 300)}`);
      // Agents may not run git, so they could never mark a file resolved, and a goal check reading
      // `git status` would keep failing. Staging the files with their markers leaves the merge in
      // progress for Agent Fleet to commit; the markers in the files are what the agent resolves.
      await runGit(["add", "--", ...conflicted], worktreePath);
      return conflicted;
    }
  },
  async mergeOntoNewBase(worktreePath, { commit, previousBranch, previousHead, message }) {
    if (await isMerging(worktreePath)) return { conflicted: [], previous: null };
    if (await isAncestor(worktreePath, commit, "HEAD")) return { conflicted: [], previous: null };
    const previous = (previousBranch ? await commonCommit(worktreePath, previousBranch) : null) ?? previousHead;
    if (!previous) throw new LandingError("Cannot move the work onto its new base: the commit it was built on is unknown");
    const bridge = (await wrapGit("git commit-tree", () => runGit(["commit-tree", `${commit}^{tree}`, "-p", previous, "-m", headerOnly(message)], worktreePath))).trim();
    try {
      await runGit(["merge", "--no-commit", "--no-ff", bridge], worktreePath);
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      const conflicted = await conflictedFilesIn(worktreePath);
      if (conflicted.length === 0) throw new LandingError(`Moving the work onto its new base failed: ${error.message.slice(0, 300)}`);
      await recordMergedCommit(worktreePath, commit);
      await runGit(["add", "--", ...conflicted], worktreePath);
      return { conflicted, previous };
    }
    await recordMergedCommit(worktreePath, commit);
    await wrapGit("git commit", () => runGit(["commit", "-q", "--allow-empty", "-m", headerOnly(message)], worktreePath));
    return { conflicted: [], previous };
  },
  async abortMerge(worktreePath) {
    if (await isMerging(worktreePath)) await wrapGit("git merge --abort", () => runGit(["merge", "--abort"], worktreePath));
  },
  async setPullRequestBase(repoPath, prUrl, base) {
    const number = /\/(\d+)\/?$/.exec(prUrl)?.[1];
    if (!number) throw new LandingError(`${prUrl} is not a pull request link`);
    await runGh(["api", "-X", "PATCH", `repos/{owner}/{repo}/pulls/${number}`, "-f", `base=${base}`], repoPath);
  },
  async mergeCommitOf(repoPath, prUrl) {
    const output = await runGh(["pr", "view", prUrl, "--json", "mergeCommit"], repoPath);
    const parsed = mergeCommitSchema.safeParse(JSON.parse(output));
    if (!parsed.success) throw new LandingError(`Unexpected gh pr view output for ${prUrl}: ${output.slice(0, 200)}`);
    return parsed.data.mergeCommit?.oid ?? null;
  },
  async mergeIntoBranch(worktreePath, branch, message) {
    const workCommit = (await wrapGit("git rev-parse", () => runGit(["rev-parse", "HEAD"], worktreePath))).trim();
    for (let attempt = 0; attempt < MERGE_PUSH_ATTEMPTS; attempt++) {
      if (await mergeOnce(worktreePath, branch, message, workCommit)) return;
    }
    throw new LandingError(`Could not push the merge into ${branch}: it kept moving while merging`);
  },
};

export function branchNameFor(commitTitle: string, title: string, taskId: string): string {
  const type = /^([a-z]+)[(:!]/.exec(commitTitle)?.[1] ?? "feat";
  const prefix = COMMIT_TYPES.has(type) ? type : "feat";
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${prefix}/${slug || "task"}-${taskId.slice(0, 8)}`;
}

export function childBranchName(integrationBranch: string, commitTitle: string, title: string, taskId: string): string {
  const ownName = branchNameFor(commitTitle, title, taskId);
  return `${integrationBranch}--${ownName.slice(ownName.indexOf("/") + 1)}`;
}

export function fallbackCommitTitle(title: string): string {
  const description = title.trim().replace(/\.$/, "");
  return `feat: ${description.charAt(0).toLowerCase()}${description.slice(1)}`.slice(0, 72);
}
