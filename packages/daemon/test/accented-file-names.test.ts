import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedFilesOf } from "../src/progress.ts";
import { systemGatherGit } from "../src/run-merge.ts";
import { restoreSnapshot, snapshotWorktree } from "../src/snapshot.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";
import { systemLandingGit } from "../src/task-landing.ts";
import { computeWorktreeDiff } from "../src/worktree-diff.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const NOTES = "tài liệu/ghi chú.txt";
const OLD_TEST = "test/giỏ hàng.test.mjs";

let root: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const write = (cwd: string, name: string, text: string) => {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  writeFileSync(join(cwd, name), text);
};
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
};

function commitBothSidesOf(name: string): void {
  git(repo, "switch", "-q", "-c", "feat/notes");
  write(repo, name, "notes of the branch\n");
  commit(repo, "branch");
  git(repo, "switch", "-q", "main");
  write(repo, name, "notes of main\n");
  commit(repo, "main");
  git(repo, "push", "-q", "origin", "main");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-accented-"));
  repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(root, "clone", "-q", join(root, "origin.git"), repo);
  git(repo, "switch", "-q", "-C", "main");
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.invalid"], ["core.autocrlf", "false"]] as const) git(repo, "config", key, value);
  write(repo, ".gitignore", ".claude/worktrees/\n");
  write(repo, NOTES, "notes\n");
  write(repo, OLD_TEST, "export {};\n");
  commit(repo, "init");
  git(repo, "push", "-q", "origin", "main");
});

afterEach(() => removeFolder(root));

describe("files with accented names", () => {
  it("are left with their markers, and staged, when the base branch is merged in", async () => {
    commitBothSidesOf(NOTES);
    git(repo, "switch", "-q", "feat/notes");

    await expect(systemLandingGit.mergeForResolution(repo, "main", "Merge main")).resolves.toEqual([NOTES]);
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("");
  });

  it("are named as they are when landing conflicts", async () => {
    commitBothSidesOf(NOTES);
    git(repo, "switch", "-q", "feat/notes");

    await expect(systemLandingGit.mergeIntoBranch(repo, "main", "Merge")).rejects.toThrow(`Merging into main conflicts in: ${NOTES}`);
  });

  it("count as old tests changed, so the pull request does not merge on its own", async () => {
    const base = git(repo, "rev-parse", "HEAD");
    write(repo, OLD_TEST, "export const weaker = true;\n");
    const diff = await computeWorktreeDiff(repo, base);

    expect(changedFilesOf(diff)).toEqual([OLD_TEST]);
    expect(suspectChangesOf(diff, "shop")).toEqual([`shop: \`${OLD_TEST}\` (existing test changed)`]);
  });

  it("are deleted again when the snapshot from before them is restored", async () => {
    const commitId = await snapshotWorktree(repo, "refs/agent-fleet/t1/round-1-shop", "round 1");
    write(repo, "tài liệu/mới.txt", "added later\n");

    await expect(restoreSnapshot(repo, commitId)).resolves.toEqual(["tài liệu/mới.txt"]);
    expect(existsSync(join(repo, "tài liệu/mới.txt"))).toBe(false);
  });

  it("are named as they are when two gathered runs conflict", async () => {
    const runs = ["a", "b"].map((name) => ({ name, path: join(repo, ".claude", "worktrees", `run-${name}`) }));
    for (const { name, path } of runs) {
      git(repo, "worktree", "add", "-q", "-b", `worktree-run-${name}`, path, "HEAD");
      write(path, NOTES, `notes of ${name}\n`);
    }
    const gather = ({ name, path }: { name: string; path: string }) => systemGatherGit.mergeRun({ repoPath: repo, worktreePath: path, worktreeName: `run-${name}`, summary: name, branchStamp: "stamp" });

    await expect(gather(runs[0]!)).resolves.toMatchObject({ outcome: "merged" });
    await expect(gather(runs[1]!)).resolves.toMatchObject({ outcome: "conflict", conflictedFiles: [NOTES] });
  });
});
