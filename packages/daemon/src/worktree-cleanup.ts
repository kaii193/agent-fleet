import { existsSync } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { WorktreeDeletionResult } from "@agent-fleet/shared";
import { GitCommandError, runGit } from "./git.ts";
import { removeWorktreeLinks } from "./worktree-prep.ts";

const REMOVE_RETRIES = 3;
const WORKTREE_LINE_PREFIX = "worktree ";

export interface WorktreeLocation {
  repoPath: string;
  worktreePath: string;
  worktreeName: string;
}

export function worktreeBranchName(worktreeName: string): string {
  return `worktree-${worktreeName}`;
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

async function isMergedIntoHead(repoPath: string, branch: string): Promise<boolean> {
  try {
    await runGit(["merge-base", "--is-ancestor", branch, "HEAD"], repoPath);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError) return false;
    throw error;
  }
}

async function realPathOfNearestExisting(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return path;
    return join(await realPathOfNearestExisting(parent), basename(path));
  }
}

async function comparablePath(path: string): Promise<string> {
  return (await realPathOfNearestExisting(path)).replaceAll("\\", "/").toLowerCase();
}

async function lockedWorktreePaths(repoPath: string): Promise<string[]> {
  const listing = await runGit(["worktree", "list", "--porcelain"], repoPath);
  return listing
    .split("\n\n")
    .map((block) => block.split("\n"))
    .filter((lines) => lines.some((line) => line.startsWith("locked")))
    .flatMap((lines) => lines.filter((line) => line.startsWith(WORKTREE_LINE_PREFIX)))
    .map((line) => line.slice(WORKTREE_LINE_PREFIX.length));
}

async function unlockWorktreeIfLocked(repoPath: string, worktreePath: string): Promise<void> {
  const target = await comparablePath(worktreePath);
  for (const lockedPath of await lockedWorktreePaths(repoPath)) {
    if ((await comparablePath(lockedPath)) === target) await runGit(["worktree", "unlock", lockedPath], repoPath);
  }
}

async function removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
  await unlockWorktreeIfLocked(repoPath, worktreePath);
  if (!existsSync(worktreePath)) {
    await runGit(["worktree", "prune"], repoPath);
    return;
  }
  await removeWorktreeLinks(worktreePath);
  try {
    await runGit(["-c", "core.longpaths=true", "worktree", "remove", "--force", worktreePath], repoPath);
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    await rm(worktreePath, { recursive: true, force: true, maxRetries: REMOVE_RETRIES });
    await runGit(["worktree", "prune"], repoPath);
  }
}

export async function deleteRunWorktree(
  location: WorktreeLocation,
  isUnmergedBranchConfirmed: boolean,
): Promise<WorktreeDeletionResult> {
  const branch = worktreeBranchName(location.worktreeName);
  const hasBranch = await branchExists(location.repoPath, branch);
  const hasUnmergedCommits = hasBranch && !(await isMergedIntoHead(location.repoPath, branch));
  if (hasUnmergedCommits && !isUnmergedBranchConfirmed) {
    return { outcome: "needs-confirmation", reason: "unmerged-branch", branch };
  }

  await removeWorktree(location.repoPath, location.worktreePath);
  if (hasBranch) await runGit(["branch", "-D", branch], location.repoPath);
  return { outcome: "deleted", branch };
}
