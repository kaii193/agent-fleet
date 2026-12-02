import { existsSync, lstatSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { GitCommandError, runGit } from "./git.ts";
import { runCheck } from "./check-compare.ts";

export class WorktreePrepError extends Error {
  override name = "WorktreePrepError";
}

const LINK_MANIFEST_NAME = "agent-fleet-links.json";
const ENV_FILE = ".env";
const ENV_ASSIGNMENT_PATTERN = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/;
const QUOTES_PATTERN = /^(["'])(.*)\1$/;
const LINE_BREAK_PATTERN = /\r?\n/;

export function dropMissingAbsolutePaths(envText: string, pathExists: (path: string) => boolean): string {
  return envText
    .split(LINE_BREAK_PATTERN)
    .filter((line) => {
      const value = ENV_ASSIGNMENT_PATTERN.exec(line)?.[1]?.trim();
      if (!value) return true;
      const unquoted = QUOTES_PATTERN.exec(value)?.[2] ?? value;
      return !unquoted.startsWith("/") || pathExists(unquoted);
    })
    .join("\n");
}

export function runWorktreePath(repoPath: string, worktreeName: string): string {
  return join(repoPath, ".claude", "worktrees", worktreeName);
}

export function validateLinkPath(linkPath: string): string {
  const portable = linkPath.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (!portable || isAbsolute(portable) || portable.split("/").includes("..")) {
    throw new WorktreePrepError(`"${linkPath}" must be a path inside the repository, such as node_modules or apps/web/node_modules`);
  }
  return portable;
}

async function isIgnored(repoPath: string, linkPath: string): Promise<boolean> {
  try {
    await runGit(["check-ignore", "-q", linkPath], repoPath);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError) return false;
    throw error;
  }
}

async function linkManifestPath(worktreePath: string): Promise<string> {
  const gitDirectory = (await runGit(["rev-parse", "--git-dir"], worktreePath)).trim();
  return join(resolve(worktreePath, gitDirectory), LINK_MANIFEST_NAME);
}

export async function prepareRunWorktree(repoPath: string, worktreeName: string, branchName: string, linkPaths: readonly string[], baseRef = "HEAD", setupCommands: readonly string[] = []): Promise<string[]> {
  const worktreePath = runWorktreePath(repoPath, worktreeName);
  const isNew = !existsSync(worktreePath);
  if (isNew) await runGit(["worktree", "add", "-q", "-b", branchName, worktreePath, baseRef], repoPath);

  const linked: string[] = [];
  const candidates = linkPaths.includes(ENV_FILE) ? linkPaths : [...linkPaths, ENV_FILE];
  for (const raw of candidates) {
    const linkPath = validateLinkPath(raw);
    const source = join(repoPath, linkPath);
    const target = join(worktreePath, linkPath);
    if (!existsSync(source) || existsSync(target)) continue;
    if (!(await isIgnored(repoPath, linkPath))) {
      if (linkPath === ENV_FILE && !linkPaths.includes(ENV_FILE)) continue;
      throw new WorktreePrepError(`Refusing to link ${linkPath}: git does not ignore it, so its contents would be committed`);
    }
    await mkdir(dirname(target), { recursive: true });
    if (linkPath === ENV_FILE) await writeFile(target, dropMissingAbsolutePaths(await readFile(source, "utf8"), existsSync), "utf8");
    else if ((await stat(source)).isFile()) await copyFile(source, target);
    else await symlink(source, target, "junction");
    linked.push(linkPath);
  }
  if (linked.length > 0) await writeFile(await linkManifestPath(worktreePath), JSON.stringify(linked), "utf8");
  if (isNew) await runSetupCommands(setupCommands, worktreePath);
  return linked;
}

async function runSetupCommands(setupCommands: readonly string[], worktreePath: string): Promise<void> {
  for (const command of setupCommands) {
    const result = await runCheck(command, worktreePath);
    if (result.exitCode === 0 && !result.isTimedOut) continue;
    throw new WorktreePrepError(`Setup command "${command}" ${result.isTimedOut ? "timed out" : `failed with exit ${result.exitCode ?? "none"}`}: ${result.tail.slice(-600)}`);
  }
}

export async function removeWorktreeLinks(worktreePath: string): Promise<void> {
  if (!existsSync(worktreePath)) return;
  let manifest: string;
  try {
    manifest = await readFile(await linkManifestPath(worktreePath), "utf8");
  } catch (error) {
    if (error instanceof GitCommandError || (error instanceof Error && "code" in error && error.code === "ENOENT")) return;
    throw error;
  }
  const linked: unknown = JSON.parse(manifest);
  if (!Array.isArray(linked)) return;
  for (const linkPath of linked) {
    if (typeof linkPath !== "string") continue;
    const target = normalize(join(worktreePath, validateLinkPath(linkPath)));
    if (existsSync(target) && (lstatSync(target).isSymbolicLink() || lstatSync(target).isFile())) await rm(target);
  }
}
