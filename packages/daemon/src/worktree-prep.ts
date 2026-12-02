import { existsSync, lstatSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { GitCommandError, runGit } from "./git.ts";

export class WorktreePrepError extends Error {
  override name = "WorktreePrepError";
}

const LINK_MANIFEST_NAME = "agent-fleet-links.json";
const ENV_FILE = ".env";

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

export async function prepareRunWorktree(repoPath: string, worktreeName: string, branchName: string, linkPaths: readonly string[], baseRef = "HEAD"): Promise<string[]> {
  const worktreePath = runWorktreePath(repoPath, worktreeName);
  if (!existsSync(worktreePath)) await runGit(["worktree", "add", "-q", "-b", branchName, worktreePath, baseRef], repoPath);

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
    if ((await stat(source)).isFile()) await copyFile(source, target);
    else await symlink(source, target, "junction");
    linked.push(linkPath);
  }
  if (linked.length > 0) await writeFile(await linkManifestPath(worktreePath), JSON.stringify(linked), "utf8");
  return linked;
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
