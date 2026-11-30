import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGit } from "../src/git.ts";
import { deleteRunWorktree, worktreeBranchName, type WorktreeLocation } from "../src/worktree-cleanup.ts";

const COMMIT_IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

async function createRepoWithLockedWorktree(worktreeName: string): Promise<WorktreeLocation> {
  const repoPath = await mkdtemp(join(tmpdir(), "agent-fleet-cleanup-"));
  await runGit(["init", "-q", "-b", "main"], repoPath);
  await writeFile(join(repoPath, "README.md"), "base\n");
  await runGit(["add", "README.md"], repoPath);
  await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "init"], repoPath);
  const worktreePath = join(repoPath, ".claude", "worktrees", worktreeName);
  await runGit(["worktree", "add", "-q", "--lock", "-b", worktreeBranchName(worktreeName), worktreePath, "HEAD"], repoPath);
  return { repoPath, worktreePath, worktreeName };
}

async function commitInWorktree(location: WorktreeLocation): Promise<void> {
  await writeFile(join(location.worktreePath, "AGENT.md"), "agent work\n");
  await runGit(["add", "AGENT.md"], location.worktreePath);
  await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "agent"], location.worktreePath);
}

async function branchList(repoPath: string): Promise<string> {
  return runGit(["branch", "--list"], repoPath);
}

describe("deleteRunWorktree", () => {
  it("removes a locked worktree with uncommitted changes and its merged branch", async () => {
    const location = await createRepoWithLockedWorktree("run-merged");
    await writeFile(join(location.worktreePath, "UNCOMMITTED.md"), "draft\n");

    const result = await deleteRunWorktree(location, false);

    expect(result).toEqual({ outcome: "deleted", branch: "worktree-run-merged" });
    expect(existsSync(location.worktreePath)).toBe(false);
    expect(await branchList(location.repoPath)).not.toContain("worktree-run-merged");
  });

  it("asks for confirmation before deleting a branch with unmerged commits, and changes nothing", async () => {
    const location = await createRepoWithLockedWorktree("run-unmerged");
    await commitInWorktree(location);

    const result = await deleteRunWorktree(location, false);

    expect(result).toEqual({ outcome: "needs-confirmation", reason: "unmerged-branch", branch: "worktree-run-unmerged" });
    expect(existsSync(location.worktreePath)).toBe(true);
    expect(await branchList(location.repoPath)).toContain("worktree-run-unmerged");
  });

  it("deletes the worktree and the unmerged branch once confirmed", async () => {
    const location = await createRepoWithLockedWorktree("run-confirmed");
    await commitInWorktree(location);

    const result = await deleteRunWorktree(location, true);

    expect(result.outcome).toBe("deleted");
    expect(existsSync(location.worktreePath)).toBe(false);
    expect(await branchList(location.repoPath)).not.toContain("worktree-run-confirmed");
  });

  it("cleans up git's record when the worktree folder was already removed by hand", async () => {
    const location = await createRepoWithLockedWorktree("run-gone");
    await runGit(["worktree", "unlock", location.worktreePath], location.repoPath);
    await rm(location.worktreePath, { recursive: true, force: true });

    const result = await deleteRunWorktree(location, false);

    expect(result.outcome).toBe("deleted");
    expect(await runGit(["worktree", "list"], location.repoPath)).not.toContain("run-gone");
  });
});
