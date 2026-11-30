import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "./git.ts";

export async function computeWorktreeDiff(worktreePath: string, baseCommit: string): Promise<string> {
  const scratchIndexDirectory = await mkdtemp(join(tmpdir(), "agent-fleet-index-"));
  const envWithScratchIndex = { ...process.env, GIT_INDEX_FILE: join(scratchIndexDirectory, "index") };
  try {
    await runGit(["read-tree", "HEAD"], worktreePath, envWithScratchIndex);
    await runGit(["add", "--all"], worktreePath, envWithScratchIndex);
    return await runGit(["diff", "--cached", baseCommit], worktreePath, envWithScratchIndex);
  } finally {
    await rm(scratchIndexDirectory, { recursive: true, force: true });
  }
}
