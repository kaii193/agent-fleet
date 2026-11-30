import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runGit } from "../src/git.ts";
import { computeWorktreeDiff } from "../src/worktree-diff.ts";

const COMMIT_IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

let worktreePath = "";
let baseCommit = "";

beforeAll(async () => {
  const repoPath = await mkdtemp(join(tmpdir(), "agent-fleet-diff-"));
  await runGit(["init", "-q", "-b", "main"], repoPath);
  await writeFile(join(repoPath, "README.md"), "original\n");
  await runGit(["add", "README.md"], repoPath);
  await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "init"], repoPath);
  baseCommit = (await runGit(["rev-parse", "HEAD"], repoPath)).trim();

  worktreePath = join(repoPath, ".claude", "worktrees", "run-x");
  await runGit(["worktree", "add", "-q", "-b", "worktree-run-x", worktreePath, "HEAD"], repoPath);
  await writeFile(join(worktreePath, "README.md"), "changed by agent\n");
  await writeFile(join(worktreePath, "NEW.md"), "brand new file\n");
});

describe("computeWorktreeDiff", () => {
  it("includes edits to tracked files", async () => {
    const diff = await computeWorktreeDiff(worktreePath, baseCommit);

    expect(diff).toContain("-original");
    expect(diff).toContain("+changed by agent");
  });

  it("includes files the agent created but never staged", async () => {
    expect(await computeWorktreeDiff(worktreePath, baseCommit)).toContain("+brand new file");
  });

  it("includes changes the agent committed on its branch", async () => {
    await runGit(["add", "README.md"], worktreePath);
    await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "agent commit"], worktreePath);

    expect(await computeWorktreeDiff(worktreePath, baseCommit)).toContain("+changed by agent");
  });

  it("leaves the worktree's own index untouched", async () => {
    await computeWorktreeDiff(worktreePath, baseCommit);

    expect(await runGit(["status", "--porcelain"], worktreePath)).toContain("?? NEW.md");
  });
});
