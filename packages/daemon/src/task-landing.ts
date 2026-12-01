import { execFile } from "node:child_process";
import type { PullRequestChecks } from "@agent-fleet/shared";
import { z } from "zod";
import { GitCommandError, runGit } from "./git.ts";
import { summarizeChecks } from "./task-sweep.ts";

export class LandingError extends Error {
  override name = "LandingError";
}

export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

export interface PullRequestInput {
  base: string;
  head: string;
  title: string;
  bodyFile: string;
}

export interface PullRequestDetails {
  createdAt: string;
  checks: PullRequestChecks;
}

export interface LandingGit {
  fetchTarget(repoPath: string, targetBranch: string): Promise<string>;
  commitAll(worktreePath: string, message: string, baseCommit: string): Promise<boolean>;
  pushBranch(worktreePath: string, branch: string): Promise<void>;
  createPullRequest(repoPath: string, input: PullRequestInput): Promise<string>;
  enableAutoMerge(repoPath: string, prUrl: string, method: string): Promise<void>;
  pullRequestState(repoPath: string, prUrl: string): Promise<PullRequestState>;
  pullRequestDetails(repoPath: string, prUrl: string): Promise<PullRequestDetails>;
}

const GH_TIMEOUT_MS = 120_000;
const FLEET_IDENTITY = ["-c", "user.name=agent-fleet", "-c", "user.email=agent-fleet@localhost"];
const PULL_REQUEST_STATES: Record<string, PullRequestState> = { OPEN: "OPEN", MERGED: "MERGED", CLOSED: "CLOSED" };
const pullRequestDetailsSchema = z.object({
  createdAt: z.string(),
  statusCheckRollup: z.array(z.object({ status: z.string().nullish(), conclusion: z.string().nullish(), state: z.string().nullish() }).loose()).nullish(),
});
const COMMIT_TYPES = new Set(["feat", "fix", "refactor", "perf", "test", "docs", "build", "ci", "chore"]);

function ghCommand(): { file: string; prefix: string[] } {
  const configured = process.env.AGENT_FLEET_GH;
  if (configured && /\.(mjs|js)$/.test(configured)) return { file: process.execPath, prefix: [configured] };
  return { file: configured ?? "gh", prefix: [] };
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

export const systemLandingGit: LandingGit = {
  async fetchTarget(repoPath, targetBranch) {
    await wrapGit(`git fetch origin ${targetBranch}`, () => runGit(["fetch", "--quiet", "origin", targetBranch], repoPath));
    return `origin/${targetBranch}`;
  },
  async commitAll(worktreePath, message, baseCommit) {
    const status = await wrapGit("git status", () => runGit(["status", "--porcelain"], worktreePath));
    if (status.trim()) {
      await wrapGit("git add", () => runGit(["add", "--all"], worktreePath));
      await wrapGit("git commit", () => runGit([...FLEET_IDENTITY, "commit", "-q", "-m", message], worktreePath));
    }
    const ahead = await wrapGit("git rev-list", () => runGit(["rev-list", "--count", `${baseCommit}..HEAD`], worktreePath));
    return Number(ahead.trim()) > 0;
  },
  async pushBranch(worktreePath, branch) {
    await wrapGit(`git push ${branch}`, () => runGit(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], worktreePath));
  },
  async createPullRequest(repoPath, input) {
    const output = await runGh(["pr", "create", "--base", input.base, "--head", input.head, "--title", input.title, "--body-file", input.bodyFile], repoPath);
    const url = output.trim().split(/\s+/).find((word) => word.startsWith("http"));
    if (!url) throw new LandingError(`gh pr create did not print a pull request URL: ${output.trim().slice(0, 200)}`);
    return url;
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

export function fallbackCommitTitle(title: string): string {
  const description = title.trim().replace(/\.$/, "");
  return `feat: ${description.charAt(0).toLowerCase()}${description.slice(1)}`.slice(0, 72);
}
