import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunMergeResult } from "@agent-fleet/shared";
import { GitCommandError, runGit } from "./git.ts";
import { worktreeBranchName } from "./worktree-cleanup.ts";

export const INTEGRATION_BRANCH = "fleet/integration";
const INTEGRATION_WORKTREE_NAME = "fleet-integration";
const FLEET_IDENTITY = ["-c", "user.name=agent-fleet", "-c", "user.email=agent-fleet@localhost"];

export class IntegrationWorktreeDirtyError extends Error {
  override name = "IntegrationWorktreeDirtyError";
}

export interface RunMergeInput {
  repoPath: string;
  worktreePath: string;
  worktreeName: string;
  summary: string;
}

export function integrationWorktreePath(repoPath: string): string {
  return join(repoPath, ".claude", "worktrees", INTEGRATION_WORKTREE_NAME);
}

async function hasUncommittedChanges(worktreePath: string): Promise<boolean> {
  return (await runGit(["status", "--porcelain"], worktreePath)).trim().length > 0;
}

async function branchExists(repoPath: string, branch: string): Promise<boolean> {
  try {
    await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repoPath);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError) return false;
    throw error;
  }
}

async function isAncestor(worktreePath: string, candidate: string, target: string): Promise<boolean> {
  try {
    await runGit(["merge-base", "--is-ancestor", candidate, target], worktreePath);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError) return false;
    throw error;
  }
}

async function commitAgentChanges(input: RunMergeInput): Promise<void> {
  if (!(await hasUncommittedChanges(input.worktreePath))) return;
  await runGit(["add", "--all"], input.worktreePath);
  await runGit([...FLEET_IDENTITY, "commit", "-m", `agent run ${input.worktreeName}: ${input.summary}`], input.worktreePath);
}

async function prepareIntegrationWorktree(repoPath: string): Promise<string> {
  const path = integrationWorktreePath(repoPath);
  if (!existsSync(path)) {
    const createArgs = (await branchExists(repoPath, INTEGRATION_BRANCH))
      ? ["worktree", "add", path, INTEGRATION_BRANCH]
      : ["worktree", "add", "-b", INTEGRATION_BRANCH, path, "HEAD"];
    await runGit(createArgs, repoPath);
  }
  if (await hasUncommittedChanges(path)) {
    throw new IntegrationWorktreeDirtyError(`${path} has uncommitted changes; commit or discard them before merging more runs`);
  }
  return path;
}

async function listConflictedFiles(worktreePath: string): Promise<string[]> {
  const output = await runGit(["diff", "--name-only", "--diff-filter=U"], worktreePath);
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

export async function mergeRunIntoIntegration(input: RunMergeInput): Promise<RunMergeResult> {
  await commitAgentChanges(input);
  const runBranch = worktreeBranchName(input.worktreeName);
  const integrationPath = await prepareIntegrationWorktree(input.repoPath);

  if (await isAncestor(integrationPath, runBranch, "HEAD")) {
    return { outcome: "nothing-to-merge", integrationBranch: INTEGRATION_BRANCH };
  }

  try {
    await runGit([...FLEET_IDENTITY, "merge", "--no-ff", "-m", `Merge agent run ${input.worktreeName}: ${input.summary}`, runBranch], integrationPath);
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    const conflictedFiles = await listConflictedFiles(integrationPath);
    if (conflictedFiles.length === 0) throw error;
    await runGit(["merge", "--abort"], integrationPath);
    return { outcome: "conflict", integrationBranch: INTEGRATION_BRANCH, conflictedFiles };
  }

  const commit = (await runGit(["rev-parse", "HEAD"], integrationPath)).trim();
  return { outcome: "merged", integrationBranch: INTEGRATION_BRANCH, commit };
}
