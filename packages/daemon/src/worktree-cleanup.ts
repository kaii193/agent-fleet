import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { WorktreeDeletionResult } from "@agent-fleet/shared";
import { GitCommandError, runGit } from "./git.ts";
import { removeWorktreeLinks } from "./worktree-prep.ts";

const REMOVE_RETRIES = 3;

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

async function unlockWorktreeIfLocked(repoPath: string, worktreePath: string): Promise<void> {
  const listing = await runGit(["worktree", "list", "--porcelain"], repoPath);
  const normalizedTarget = worktreePath.replaceAll("\\", "/").toLowerCase();
  const entry = listing
    .split("\n\n")
    .find((block) => block.split("\n")[0]?.replace("worktree ", "").toLowerCase() === normalizedTarget);
  const isLocked = entry?.split("\n").some((line) => line.startsWith("locked")) ?? false;
  if (isLocked) await runGit(["worktree", "unlock", worktreePath], repoPath);
}

async function removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
  if (!existsSync(worktreePath)) {
    await runGit(["worktree", "prune"], repoPath);
    return;
  }
  await unlockWorktreeIfLocked(repoPath, worktreePath);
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
