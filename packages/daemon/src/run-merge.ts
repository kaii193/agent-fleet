import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunMergeResult } from "@agent-fleet/shared";
import { GitCommandError, runGit } from "./git.ts";
import { worktreeBranchName } from "./worktree-cleanup.ts";

const GATHER_WORKTREE_NAME = "fleet-gather";
const GATHER_BRANCH_PREFIX = "fleet/";
const FLEET_IDENTITY = ["-c", "user.name=agent-fleet", "-c", "user.email=agent-fleet@localhost"];
const CONFLICT_MARKER_PATTERN = "^(<<<<<<<|>>>>>>>)( |$)";

export class GatherWorktreeDirtyError extends Error {
  override name = "GatherWorktreeDirtyError";
}

export interface RunMergeInput {
  repoPath: string;
  worktreePath: string;
  worktreeName: string;
  summary: string;
  branchStamp: string;
}

export interface ConflictResolutionWorkspace {
  worktreePath: string;
  baseCommit: string;
  conflictedFiles: string[];
}

export type ConflictResolutionOutcome =
  | { outcome: "resolved"; gatherBranch: string; commit: string }
  | { outcome: "markers-remain"; files: string[] };

export interface GatherGit {
  mergeRun(input: RunMergeInput): Promise<RunMergeResult>;
  prepareResolution(repoPath: string, runWorktreeName: string, resolverWorktreeName: string): Promise<ConflictResolutionWorkspace>;
  completeResolution(repoPath: string, resolverWorktreeName: string, summary: string): Promise<ConflictResolutionOutcome>;
}

function gatherWorktreePath(repoPath: string): string {
  return join(repoPath, ".claude", "worktrees", GATHER_WORKTREE_NAME);
}

function linesOf(output: string): string[] {
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

async function hasUncommittedChanges(worktreePath: string): Promise<boolean> {
  return (await runGit(["status", "--porcelain"], worktreePath)).trim().length > 0;
}

async function readCommit(cwd: string, ref: string): Promise<string> {
  return (await runGit(["rev-parse", ref], cwd)).trim();
}

async function isAncestor(cwd: string, candidate: string, target: string): Promise<boolean> {
  try {
    await runGit(["merge-base", "--is-ancestor", candidate, target], cwd);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError) return false;
    throw error;
  }
}

async function commitAgentChanges(worktreePath: string, message: string): Promise<void> {
  if (!(await hasUncommittedChanges(worktreePath))) return;
  await runGit(["add", "--all"], worktreePath);
  await runGit([...FLEET_IDENTITY, "commit", "-m", message], worktreePath);
}

async function startGatherBranch(repoPath: string, branchStamp: string): Promise<string> {
  const path = gatherWorktreePath(repoPath);
  const branch = `${GATHER_BRANCH_PREFIX}${branchStamp}`;
  const mainHead = await readCommit(repoPath, "HEAD");
  if (existsSync(path)) {
    await runGit(["checkout", "-q", "-b", branch, mainHead], path);
  } else {
    await runGit(["worktree", "add", "-q", "-b", branch, path, mainHead], repoPath);
  }
  return branch;
}

async function currentGatherBranch(repoPath: string, branchStamp: string): Promise<{ path: string; branch: string }> {
  const path = gatherWorktreePath(repoPath);
  if (!existsSync(path)) return { path, branch: await startGatherBranch(repoPath, branchStamp) };
  if (await hasUncommittedChanges(path)) {
    throw new GatherWorktreeDirtyError(`${path} has uncommitted changes; commit or discard them before more runs are gathered`);
  }

  const branch = (await runGit(["branch", "--show-current"], path)).trim();
  const gatherTip = await readCommit(path, "HEAD");
  const mainHead = await readCommit(repoPath, "HEAD");
  const isAlreadyInMain = gatherTip !== mainHead && (await isAncestor(repoPath, gatherTip, mainHead));
  if (!branch.startsWith(GATHER_BRANCH_PREFIX) || isAlreadyInMain) {
    return { path, branch: await startGatherBranch(repoPath, branchStamp) };
  }
  return { path, branch };
}

async function mergeRun(input: RunMergeInput): Promise<RunMergeResult> {
  await commitAgentChanges(input.worktreePath, `agent run ${input.worktreeName}: ${input.summary}`);
  const runBranch = worktreeBranchName(input.worktreeName);
  const gather = await currentGatherBranch(input.repoPath, input.branchStamp);

  if (await isAncestor(gather.path, runBranch, "HEAD")) {
    return { outcome: "nothing-to-merge", integrationBranch: gather.branch };
  }

  try {
    await runGit([...FLEET_IDENTITY, "merge", "--no-ff", "-m", `Gather agent run ${input.worktreeName}: ${input.summary}`, runBranch], gather.path);
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    const conflictedFiles = linesOf(await runGit(["diff", "--name-only", "--diff-filter=U"], gather.path));
    if (conflictedFiles.length === 0) throw error;
    await runGit(["merge", "--abort"], gather.path);
    return { outcome: "conflict", integrationBranch: gather.branch, conflictedFiles };
  }
  return { outcome: "merged", integrationBranch: gather.branch, commit: await readCommit(gather.path, "HEAD") };
}

async function prepareResolution(repoPath: string, runWorktreeName: string, resolverWorktreeName: string): Promise<ConflictResolutionWorkspace> {
  const gatherPath = gatherWorktreePath(repoPath);
  const gatherTip = await readCommit(gatherPath, "HEAD");
  const resolverPath = join(repoPath, ".claude", "worktrees", resolverWorktreeName);
  await runGit(["worktree", "add", "-q", "-b", worktreeBranchName(resolverWorktreeName), resolverPath, gatherTip], repoPath);

  try {
    await runGit([...FLEET_IDENTITY, "merge", "--no-ff", "--no-commit", worktreeBranchName(runWorktreeName)], resolverPath);
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
  }
  const conflictedFiles = linesOf(await runGit(["diff", "--name-only", "--diff-filter=U"], resolverPath));
  return { worktreePath: resolverPath, baseCommit: gatherTip, conflictedFiles };
}

async function filesWithConflictMarkers(worktreePath: string): Promise<string[]> {
  try {
    return linesOf(await runGit(["grep", "-l", "-E", CONFLICT_MARKER_PATTERN], worktreePath));
  } catch (error) {
    if (error instanceof GitCommandError) return [];
    throw error;
  }
}

async function completeResolution(repoPath: string, resolverWorktreeName: string, summary: string): Promise<ConflictResolutionOutcome> {
  const resolverPath = join(repoPath, ".claude", "worktrees", resolverWorktreeName);
  await runGit(["add", "--all"], resolverPath);
  const remaining = await filesWithConflictMarkers(resolverPath);
  if (remaining.length > 0) return { outcome: "markers-remain", files: remaining };

  await runGit([...FLEET_IDENTITY, "commit", "--allow-empty", "-m", `Resolve gather conflicts: ${summary}`], resolverPath);
  const gatherPath = gatherWorktreePath(repoPath);
  await runGit(["merge", "--ff-only", worktreeBranchName(resolverWorktreeName)], gatherPath);
  return {
    outcome: "resolved",
    gatherBranch: (await runGit(["branch", "--show-current"], gatherPath)).trim(),
    commit: await readCommit(gatherPath, "HEAD"),
  };
}

export const systemGatherGit: GatherGit = { mergeRun, prepareResolution, completeResolution };
