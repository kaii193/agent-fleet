import { createHash } from "node:crypto";
import { existsSync, type Dirent } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SkillsReport, SkillState, SkillStatus } from "@agent-fleet/shared";

// scripts/install.mjs imports this file from a fresh clone, before anything is installed: it may
// import only Node's own modules and types.

export const DEFAULT_SKILL_NAMES: readonly string[] = [
  "af-setup",
  "af-brainstorm",
  "af-fleet-task",
  "af-write-requirement",
  "af-planning",
  "af-review-adversarial-general",
  "af-start-coding",
  "af-debugging",
  "af-review-diff",
  "af-review-edge-case-hunter",
  "af-review-verification-gap",
];

const PACKAGED_SKILLS_DIR = resolve(import.meta.dirname, "..", "skills");
const SOURCE_SKILLS_DIR = resolve(import.meta.dirname, "..", "..", "..", "skills");

export const BUNDLED_SKILLS_DIR = existsSync(PACKAGED_SKILLS_DIR) ? PACKAGED_SKILLS_DIR : SOURCE_SKILLS_DIR;

export const SKILL_MARKER_FILE = ".agent-fleet.json";
export const SKILL_STAGING_DIR = ".agent-fleet-staging";
const SKILL_PREFIX = "af-";
const STAGED_NEW_DIR = "new";
const STAGED_OLD_DIR = "old";

// scripts/install.mjs once copied skills without a marker. A copy that still equals the release
// before the first marked one was never edited, so it may be updated.
const EARLIER_RELEASE_HASHES: Readonly<Record<string, readonly string[]>> = {
  "af-fleet-task": ["883a68589d2937fc09480d84ed94910f1033bae14c1592f05f84ddbfc54c930b"],
  "af-planning": ["24414f9d2525cffdcdc610447a6421e88cc86ecd402e06091a16fb5ffc2b599d"],
  "af-setup": ["434bdfc09c1ffc880e308cdab7ea59b97bc2468325e50a82d708fcb0142b0cc9"],
  "af-start-code-commit": ["e7c368145ade98c236d85b1259cde659a688259c91a16933f38a654067e837e6"],
  "af-start-coding": ["a30483e11725d8ff41c6e8eae6786a4bb513f0d5de8dee20e0266c79449b6e68"],
};

export interface SyncSkillsOptions {
  sourceDir: string;
  targetDir: string;
  // Skills to install when they are not there; the other bundled skills are only kept up to date.
  installMissing: readonly string[];
  isDryRun?: boolean;
}

type SkillAction = "none" | "mark" | "install" | "replace";

interface SkillPlan {
  state: SkillState;
  hasNewVersion: boolean;
  action: SkillAction;
  bundledHash: string;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function entryContent(path: string, entry: Dirent): Promise<string> {
  if (entry.isFile()) return (await readFile(path, "latin1")).replaceAll("\r\n", "\n");
  return entry.isSymbolicLink() ? `link to ${await readlink(path)}` : "not a file";
}

export async function hashSkill(directory: string): Promise<string> {
  const entries = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => ({ entry, path: join(entry.parentPath, entry.name) }))
    .map(({ entry, path }) => ({ entry, path, name: path.slice(directory.length + 1).replaceAll("\\", "/") }))
    .filter(({ name }) => name !== SKILL_MARKER_FILE)
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  const hash = createHash("sha256");
  for (const { entry, path, name } of entries) hash.update(JSON.stringify([name, await entryContent(path, entry)]));
  return hash.digest("hex");
}

async function readMarkerHash(directory: string): Promise<string | null> {
  try {
    const marker: unknown = JSON.parse(await readFile(join(directory, SKILL_MARKER_FILE), "utf8"));
    return typeof marker === "object" && marker !== null && "hash" in marker && typeof marker.hash === "string" ? marker.hash : null;
  } catch (error) {
    if (isMissingFile(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

function writeMarker(directory: string, hash: string): Promise<void> {
  return writeFile(join(directory, SKILL_MARKER_FILE), `${JSON.stringify({ hash })}\n`, "utf8");
}

async function planSkill(source: string, target: string, name: string, isWanted: boolean): Promise<SkillPlan | null> {
  const bundledHash = await hashSkill(source);
  const installed = await lstat(target).catch((error: unknown) => {
    if (isMissingFile(error)) return null;
    throw error;
  });
  if (!installed) return isWanted ? { state: "installed", hasNewVersion: false, action: "install", bundledHash } : null;
  if (!installed.isDirectory()) return { state: "edited", hasNewVersion: true, action: "none", bundledHash };

  const installedHash = await hashSkill(target);
  const markerHash = await readMarkerHash(target);
  if (installedHash === bundledHash) return { state: "current", hasNewVersion: false, action: markerHash === bundledHash ? "none" : "mark", bundledHash };
  const isUntouched = installedHash === markerHash || EARLIER_RELEASE_HASHES[name]?.includes(installedHash) === true;
  if (isUntouched) return { state: "updated", hasNewVersion: false, action: "replace", bundledHash };
  return { state: "edited", hasNewVersion: markerHash !== bundledHash, action: "none", bundledHash };
}

async function putInPlace(source: string, targetDir: string, name: string, plan: SkillPlan): Promise<void> {
  const target = join(targetDir, name);
  const staging = join(targetDir, SKILL_STAGING_DIR);
  const stagedNew = join(staging, STAGED_NEW_DIR, name);
  const stagedOld = join(staging, STAGED_OLD_DIR, name);
  await mkdir(join(staging, STAGED_NEW_DIR), { recursive: true });
  await mkdir(join(staging, STAGED_OLD_DIR), { recursive: true });
  await cp(source, stagedNew, { recursive: true });
  await writeMarker(stagedNew, plan.bundledHash);
  if (plan.action === "replace") await rename(target, stagedOld);
  try {
    await rename(stagedNew, target);
  } catch (error) {
    if (plan.action === "replace") await rename(stagedOld, target);
    throw error;
  }
  await rm(stagedOld, { recursive: true, force: true });
}

// A replace cut short leaves the user's only copy in staging: it goes back before staging is deleted.
async function clearStaging(targetDir: string): Promise<void> {
  const staging = join(targetDir, SKILL_STAGING_DIR);
  const oldCopies = await readdir(join(staging, STAGED_OLD_DIR)).catch((error: unknown) => {
    if (isMissingFile(error)) return [];
    throw error;
  });
  for (const name of oldCopies) {
    if (!existsSync(join(targetDir, name))) await rename(join(staging, STAGED_OLD_DIR, name), join(targetDir, name));
  }
  await rm(staging, { recursive: true, force: true });
}

async function listBundledSkills(sourceDir: string): Promise<string[]> {
  const entries = await readdir(sourceDir, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(SKILL_PREFIX)).map((entry) => entry.name);
  if (names.length === 0) throw new Error(`${sourceDir} holds no skill`);
  return names.sort();
}

async function syncSkill(name: string, options: SyncSkillsOptions): Promise<SkillStatus | null> {
  const source = join(options.sourceDir, name);
  const target = join(options.targetDir, name);
  try {
    const plan = await planSkill(source, target, name, options.installMissing.includes(name));
    if (!plan) return null;
    if (!options.isDryRun && plan.action === "mark") await writeMarker(target, plan.bundledHash);
    if (!options.isDryRun && (plan.action === "install" || plan.action === "replace")) await putInPlace(source, options.targetDir, name, plan);
    return { name, state: plan.state, hasNewVersion: plan.hasNewVersion, detail: null };
  } catch (error) {
    return { name, state: "failed", hasNewVersion: false, detail: messageOf(error) };
  }
}

// Brings the bundled skills into the user's skills folder. Only a skill whose content is provably
// Agent Fleet's own is ever replaced; anything else is left alone and reported.
export async function syncSkills(options: SyncSkillsOptions): Promise<SkillsReport> {
  const report: SkillsReport = { directory: options.targetDir, skills: [], error: null };
  try {
    const names = await listBundledSkills(options.sourceDir);
    if (!options.isDryRun) {
      await mkdir(options.targetDir, { recursive: true });
      await clearStaging(options.targetDir);
    }
    for (const name of names) {
      const status = await syncSkill(name, options);
      if (status) report.skills.push(status);
    }
    if (!options.isDryRun) await clearStaging(options.targetDir);
  } catch (error) {
    report.error = messageOf(error);
  }
  return report;
}
