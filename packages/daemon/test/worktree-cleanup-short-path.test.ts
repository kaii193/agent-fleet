import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "../src/git.ts";
import { deleteRunWorktree, worktreeBranchName, type WorktreeLocation } from "../src/worktree-cleanup.ts";

const COMMIT_IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
const PRINT_SHORT_PATH = 'for %I in ("%LONG_PATH%") do @echo %~sI';

const temporaryFolders: string[] = [];

afterEach(async () => {
  for (const folder of temporaryFolders.splice(0)) await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

async function createTemporaryFolder(prefix: string): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  temporaryFolders.unshift(folder);
  return folder;
}

function locationUnder(repoPath: string, worktreeName: string): WorktreeLocation {
  return { repoPath, worktreePath: join(repoPath, ".claude", "worktrees", worktreeName), worktreeName };
}

async function addLockedWorktree(repoPath: string, worktreeName: string): Promise<WorktreeLocation> {
  const location = locationUnder(repoPath, worktreeName);
  await runGit(["worktree", "add", "-q", "--lock", "-b", worktreeBranchName(worktreeName), location.worktreePath, "HEAD"], repoPath);
  return location;
}

async function createRepoWithLockedWorktree(worktreeName: string): Promise<string> {
  const repoPath = await createTemporaryFolder("agent-fleet-cleanup-");
  await runGit(["init", "-q", "-b", "main"], repoPath);
  await writeFile(join(repoPath, "README.md"), "base\n");
  await runGit(["add", "README.md"], repoPath);
  await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "init"], repoPath);
  await addLockedWorktree(repoPath, worktreeName);
  return repoPath;
}

async function throughJunction(realPath: string): Promise<string> {
  const junction = join(await createTemporaryFolder("agent-fleet-junction-"), "repo");
  await symlink(realPath, junction, "junction");
  return junction;
}

async function asShortName(realPath: string): Promise<string> {
  if (process.platform !== "win32") return throughJunction(realPath);
  const shortPath = execSync(PRINT_SHORT_PATH, {
    encoding: "utf8",
    env: { ...process.env, LONG_PATH: realPath },
    windowsHide: true,
  }).trim();
  const hasShortName = basename(shortPath).toLowerCase() !== basename(realPath).toLowerCase();
  return hasShortName ? shortPath : throughJunction(realPath);
}

async function worktreeBlocks(repoPath: string): Promise<string[]> {
  return (await runGit(["worktree", "list", "--porcelain"], repoPath)).split("\n\n");
}

describe("deleteRunWorktree with another spelling of the repository path", () => {
  const spellings = [
    { spelling: "a Windows short name", respell: asShortName },
    { spelling: "a junction", respell: throughJunction },
  ];

  it.each(spellings)("removes a locked worktree, git's record and its merged branch when the repository is given as $spelling", async ({ respell }) => {
    const realRepoPath = await createRepoWithLockedWorktree("run-respelled");
    const respelledPath = await respell(realRepoPath);
    const location = locationUnder(respelledPath, "run-respelled");

    const result = await deleteRunWorktree(location, false);

    expect(respelledPath.toLowerCase()).not.toBe(realRepoPath.toLowerCase());
    expect(result).toEqual({ outcome: "deleted", branch: "worktree-run-respelled" });
    expect(existsSync(location.worktreePath)).toBe(false);
    expect(await runGit(["worktree", "list"], realRepoPath)).not.toContain("run-respelled");
    expect(await runGit(["branch", "--list"], realRepoPath)).not.toContain("worktree-run-respelled");
  });

  it.each(spellings)("removes a locked worktree and its unmerged branch once confirmed when the repository is given as $spelling", async ({ respell }) => {
    const realRepoPath = await createRepoWithLockedWorktree("run-confirmed");
    const location = locationUnder(await respell(realRepoPath), "run-confirmed");
    await runGit([...COMMIT_IDENTITY, "commit", "-q", "--allow-empty", "-m", "agent"], location.worktreePath);

    const result = await deleteRunWorktree(location, true);

    expect(result).toEqual({ outcome: "deleted", branch: "worktree-run-confirmed" });
    expect(existsSync(location.worktreePath)).toBe(false);
    expect(await runGit(["worktree", "list"], realRepoPath)).not.toContain("run-confirmed");
    expect(await runGit(["branch", "--list"], realRepoPath)).not.toContain("worktree-run-confirmed");
  });

  it.each(spellings)("asks before deleting an unmerged branch and changes nothing when the repository is given as $spelling", async ({ respell }) => {
    const realRepoPath = await createRepoWithLockedWorktree("run-unmerged");
    const location = locationUnder(await respell(realRepoPath), "run-unmerged");
    await runGit([...COMMIT_IDENTITY, "commit", "-q", "--allow-empty", "-m", "agent"], location.worktreePath);
    const listingBefore = await runGit(["worktree", "list", "--porcelain"], realRepoPath);

    const result = await deleteRunWorktree(location, false);

    expect(result).toEqual({ outcome: "needs-confirmation", reason: "unmerged-branch", branch: "worktree-run-unmerged" });
    expect(existsSync(location.worktreePath)).toBe(true);
    expect(await runGit(["branch", "--list"], realRepoPath)).toContain("worktree-run-unmerged");
    expect(await runGit(["worktree", "list", "--porcelain"], realRepoPath)).toBe(listingBefore);
  });

  it.each(spellings)("keeps another worktree, its lock and its branch when the repository is given as $spelling", async ({ respell }) => {
    const realRepoPath = await createRepoWithLockedWorktree("run-respelled");
    const other = await addLockedWorktree(realRepoPath, "run-other");
    const location = locationUnder(await respell(realRepoPath), "run-respelled");

    await deleteRunWorktree(location, false);

    const blocks = await worktreeBlocks(realRepoPath);
    expect(existsSync(location.worktreePath)).toBe(false);
    expect(existsSync(other.worktreePath)).toBe(true);
    expect(blocks.find((block) => block.includes("run-other"))).toMatch(/^locked/m);
    expect(await runGit(["branch", "--list"], realRepoPath)).toContain("worktree-run-other");
  });
});

describe("deleteRunWorktree when the locked worktree folder was already removed by hand", () => {
  it("removes git's record and the branch when the repository is given as a junction", async () => {
    const realRepoPath = await createRepoWithLockedWorktree("run-gone");
    const location = locationUnder(await throughJunction(realRepoPath), "run-gone");
    await rm(location.worktreePath, { recursive: true, force: true });

    const result = await deleteRunWorktree(location, false);

    expect(result.outcome).toBe("deleted");
    expect(await runGit(["worktree", "list"], realRepoPath)).not.toContain("run-gone");
    expect(await runGit(["branch", "--list"], realRepoPath)).not.toContain("worktree-run-gone");
  });

  it("leaves another locked worktree with a missing folder locked", async () => {
    const realRepoPath = await createRepoWithLockedWorktree("run-gone");
    const other = await addLockedWorktree(realRepoPath, "run-other");
    const location = locationUnder(realRepoPath, "run-gone");
    await rm(location.worktreePath, { recursive: true, force: true });
    await rm(other.worktreePath, { recursive: true, force: true });

    await deleteRunWorktree(location, false);

    const blocks = await worktreeBlocks(realRepoPath);
    expect(blocks.some((block) => block.includes("run-gone"))).toBe(false);
    expect(blocks.find((block) => block.includes("run-other"))).toMatch(/^locked/m);
    expect(await runGit(["branch", "--list"], realRepoPath)).toContain("worktree-run-other");
  });
});
