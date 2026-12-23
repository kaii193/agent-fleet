import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "./git.ts";

// The state of a worktree after a round, kept as a commit under refs/agent-fleet/ so it never moves
// the worktree's branch or what landing commits. Restoring writes that state back into the files
// (docs/design/phase-3-finish-or-stop.md, 5.10). The agent cannot run git; the daemon does this.

async function withScratchIndex<T>(work: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "agent-fleet-snapshot-"));
  try {
    return await work({ ...process.env, GIT_INDEX_FILE: join(directory, "index") });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function treeOfWorktree(worktreePath: string, env: NodeJS.ProcessEnv): Promise<string> {
  await runGit(["read-tree", "HEAD"], worktreePath, env);
  await runGit(["add", "--all"], worktreePath, env);
  return (await runGit(["write-tree"], worktreePath, env)).trim();
}

export function snapshotRef(taskId: string, round: number, repository: string): string {
  const safe = repository.replace(/[^A-Za-z0-9._-]/g, "-");
  return `refs/agent-fleet/${taskId.slice(0, 8)}/round-${round}-${safe}`;
}

export async function snapshotWorktree(worktreePath: string, ref: string, message: string): Promise<string> {
  return withScratchIndex(async (env) => {
    const tree = await treeOfWorktree(worktreePath, env);
    const commit = (await runGit(["commit-tree", tree, "-p", "HEAD", "-m", message], worktreePath, { ...env, GIT_AUTHOR_NAME: "Agent Fleet", GIT_AUTHOR_EMAIL: "agent-fleet@localhost", GIT_COMMITTER_NAME: "Agent Fleet", GIT_COMMITTER_EMAIL: "agent-fleet@localhost" })).trim();
    await runGit(["update-ref", ref, commit], worktreePath);
    return commit;
  });
}

export async function restoreSnapshot(worktreePath: string, commit: string): Promise<string[]> {
  return withScratchIndex(async (env) => {
    const current = await treeOfWorktree(worktreePath, env);
    const listing = await runGit(["diff-tree", "-r", "--no-renames", "--name-status", current, `${commit}^{tree}`], worktreePath);
    const removed = listing
      .split("\n")
      .map((line) => /^D\t(.+)$/.exec(line)?.[1])
      .filter((path): path is string => Boolean(path));
    await runGit(["read-tree", `${commit}^{tree}`], worktreePath, env);
    await runGit(["checkout-index", "--all", "--force"], worktreePath, env);
    for (const path of removed) await rm(join(worktreePath, path), { force: true });
    return listing
      .split("\n")
      .map((line) => line.split("\t")[1])
      .filter((path): path is string => Boolean(path));
  });
}

// Removes the snapshots shouldRemove picks, by the task's key and the snapshot's age. Refs of other
// things under refs/agent-fleet/ (pull requests fetched for review) are not snapshots.
export async function pruneSnapshots(repoPath: string, shouldRemove: (taskKey: string, ageMs: number) => boolean, now: number): Promise<number> {
  const listing = await runGit(["for-each-ref", "--format=%(committerdate:unix) %(refname)", "refs/agent-fleet"], repoPath);
  const refs = listing.split("\n").flatMap((line) => {
    const match = /^(\d+) (refs\/agent-fleet\/([^/]+)\/round-\d+-\S+)$/.exec(line.trim());
    return match?.[1] && match[2] && match[3] && shouldRemove(match[3], now - Number(match[1]) * 1000) ? [match[2]] : [];
  });
  for (const ref of refs) await runGit(["update-ref", "-d", ref], repoPath);
  return refs.length;
}
