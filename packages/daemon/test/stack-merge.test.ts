import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAncestor, systemLandingGit } from "../src/task-landing.ts";

let root: string;
let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const write = (name: string, lines: string[]) => writeFileSync(join(repo, name), `${lines.join("\n")}\n`);
const read = (name: string) => readFileSync(join(repo, name), "utf8").trim().split(/\r?\n/);
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

function squashIntoMain(branch: string, change: () => void = () => undefined): string {
  git("checkout", "-q", "main");
  git("merge", "-q", "--squash", branch);
  change();
  const merged = commit(`squash ${branch}`);
  git("push", "-q", "origin", "main");
  return merged;
}

const moveOnto = (target: string, previousHead: string | null = null, previousBranch: string | null = "earlier") => systemLandingGit.mergeOntoNewBase(repo, { commit: target, previousBranch, previousHead, message: "Merge main" });
const ownFiles = () => git("diff", "--name-only", "origin/main...HEAD").split("\n").filter(Boolean);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-stack-"));
  repo = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  execFileSync("git", ["clone", "-q", join(root, "origin.git"), repo]);
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("checkout", "-q", "-b", "main");
  write("base.txt", ["base"]);
  commit("init");
  git("push", "-q", "origin", "main");
  git("checkout", "-q", "-b", "earlier");
  write("shared.txt", ["one", "two", "three"]);
  commit("earlier work");
  git("push", "-q", "origin", "earlier");
  git("checkout", "-q", "-b", "later");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("mergeOntoNewBase", () => {
  it("keeps only the later change after a squash merge, even where it edits lines the earlier task added", async () => {
    write("shared.txt", ["one", "TWO", "three"]);
    const before = commit("later work");
    const target = squashIntoMain("earlier", () => write("other.txt", ["moved meanwhile"]));
    git("checkout", "-q", "later");

    const moved = await moveOnto(target);

    expect(moved.conflicted).toEqual([]);
    expect(read("shared.txt")).toEqual(["one", "TWO", "three"]);
    expect(ownFiles()).toEqual(["shared.txt"]);
    expect(git("log", "-1", "--format=%P").split(" ")).toEqual([before, target]);
    expect(await isAncestor(repo, before, "HEAD")).toBe(true);
  });

  it("takes in a commit of the earlier branch the later one never had", async () => {
    write("later.txt", ["later"]);
    commit("later work");
    git("checkout", "-q", "earlier");
    write("shared.txt", ["one", "two", "three", "four"]);
    commit("one more");
    git("push", "-q", "origin", "earlier");
    const target = squashIntoMain("earlier");
    git("checkout", "-q", "later");

    expect((await moveOnto(target)).conflicted).toEqual([]);
    expect(read("shared.txt")).toEqual(["one", "two", "three", "four"]);
    expect(ownFiles()).toEqual(["later.txt"]);
  });

  it("uses the recorded head when the earlier branch is gone", async () => {
    const earlierHead = git("rev-parse", "earlier");
    write("shared.txt", ["one", "TWO", "three"]);
    commit("later work");
    const target = squashIntoMain("earlier");
    git("checkout", "-q", "later");
    git("update-ref", "-d", "refs/remotes/origin/earlier");

    expect((await moveOnto(target, earlierHead)).conflicted).toEqual([]);
    expect(ownFiles()).toEqual(["shared.txt"]);
    await expect(systemLandingGit.mergeOntoNewBase(repo, { commit: git("rev-parse", "origin/main~1"), previousBranch: null, previousHead: null, message: "m" })).resolves.toEqual({ conflicted: [], previous: null });
  });

  it("changes nothing on a second call", async () => {
    write("later.txt", ["later"]);
    commit("later work");
    const target = squashIntoMain("earlier");
    git("checkout", "-q", "later");
    await moveOnto(target);
    const head = git("rev-parse", "HEAD");

    await moveOnto(target);

    expect(git("rev-parse", "HEAD")).toBe(head);
  });

  it("leaves markers for a real conflict, and the commit of the resolution joins the new base", async () => {
    write("shared.txt", ["one", "later", "three"]);
    const before = commit("later work");
    const target = squashIntoMain("earlier", () => write("shared.txt", ["one", "main", "three"]));
    git("checkout", "-q", "later");

    expect((await moveOnto(target)).conflicted).toEqual(["shared.txt"]);
    expect(read("shared.txt").some((line) => line.startsWith("<<<<<<<"))).toBe(true);
    await systemLandingGit.abortMerge(repo);
    expect(read("shared.txt")).toEqual(["one", "later", "three"]);
    expect(git("status", "--porcelain")).toBe("");

    await moveOnto(target);
    write("shared.txt", ["one", "main and later", "three"]);
    await systemLandingGit.commitAll(repo, "fix: resolve", before);
    expect(git("log", "-1", "--format=%P").split(" ")).toEqual([before, target]);
    expect(ownFiles()).toEqual(["shared.txt"]);
  });
});
