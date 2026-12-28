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

// Stands in EARLIER_RELEASE_HASHES where an entry was removed. It is no content hash, so it matches no copy.
export const REMOVED_RELEASE = "removed release";

// Every released version of each skill, oldest first, the current one last. Append only: a version's
// place in its list is the revision in the marker, which tells an older app that a copy is newer.
// scripts/install.mjs once copied skills without a marker; a copy that equals any version here was
// never edited. scripts/e2e/skill-history-check.ts fails when a version is missing or misplaced.
// A removed entry leaves REMOVED_RELEASE in its place: later versions must keep their revision, or an
// app with the longer table overwrites a newer copy.
export const EARLIER_RELEASE_HASHES: Readonly<Record<string, readonly string[]>> = {
  "af-brainstorm": ["40d854aa576b74ebc1f23a22eb222f9bac273d2a1876eefb4214b9bbb65a6244"],
  "af-brd-format": ["baa8fc7648ccb40b5cb0b605cddfe98bd0c39b0ae2bdeb636ef8ceec13815f8b"],
  "af-brd-from-code": ["9549fba568b6bc8ae56a8b0daac0d2c03ce739d48c8d0210b871ab488c29ef31"],
  "af-build-base-component": ["8e2c589d6d22948c0835f8ce46aef0525694e4480c777fa003e6789019889da7"],
  "af-create-pr": ["227396e66894fd4e12b423a778b68b247c82684a533188abcb02c8000a773954"],
  "af-debugging": ["a4691195bf4831f2ddd43689edb6dd420aee1e1d2c671f90a871f8a0ea9a1638"],
  "af-editorial-review-prose": ["779f842ba08471930a415c94cb0523ce65708d38f90a15f6f56c2a01ffeb8ac2"],
  "af-fleet-task": [
    "9a01c89cac463f0d6d3a6df72c49dea2626f81974960466fd27c808052b7dbba",
    "5fe5e46c5128fc4efbaa74dc0b04e1376f50926bc3fb0933baeff72a4d3f136b",
    "2016bb0ba5c6e837e7f8c8308b10251b98242e320b76a8afc85fcb277c560d10",
    "c55fa9e1b4d869bdf5f0b27eaf63032fde7f68f9fedbe1cd154dc7a49b17b3aa",
    "39d3eea43f20c714afecd2a31f9b395f2d80763b38c8acd9ffbeedc709548a43",
    "115206f50682964c6d54dd49bb3b3b1c47b52abc89f4a17a4f688e72dd37c815",
    "a3a4c193d1a77e341acda882153a8c6eb20db1733385063cf6b47dd7dfeaf053",
    "18ea3b8c746d04f3e888da4250a32fe2ef6f4e3bac19e5177d12984c37082fa3",
    "3a543efa3aed82c576979ef92f04da4eb7eab0610d0931052f1fa8e850779dac",
    "77cf9c3a902e0a0d85bccff336c5201767ab4173a686f68ab2d4192d0d4ca25c",
    "cf7ff31d2eea070e5e29642a9616b9dcbca4abf9817b84cb28e43753e4e9c092",
    "a97f4f5babdacb9b71b5280f4953c99953fb5c72925ec6204e74037e0c2b0baa",
    "883a68589d2937fc09480d84ed94910f1033bae14c1592f05f84ddbfc54c930b",
    "fb596456156814ba2dc4f8b2d67b485440315a5c06757db18cc968ad6fe2e3b5",
    "d98fe0f6fd205b5a6b4d254ddf673e5580d37e90247b4af8c2440f9149a00b91",
  ],
  "af-frontend-patterns": ["4d41870153b31ddf8dee285b7ea83eba2bc741eead969d1746dc245dce33212b"],
  "af-planning": [
    "24414f9d2525cffdcdc610447a6421e88cc86ecd402e06091a16fb5ffc2b599d",
    "be653586f38bc8b65e5b0a133b65d00869580bb4b541522dbee5f30f65e806fa",
  ],
  "af-review-adversarial-general": ["adc16dbe4400235d3e3e4fbdf7af4dac72657977c599d375c740b47bc8a99a5b"],
  "af-review-diff": [
    "09e923899687372738516373beabf12c571a9cb4528ad60ca67617d5c6cb9b1b",
    "6cbf5f08202a84c26e128de26dd56d1ded4da3cae3a65b3af25923aa9bfd43ec",
  ],
  "af-review-edge-case-hunter": ["d9276f02d057056adf9d2a6871f30e587d067a04270f15f9b6072ba4f89d2fb0"],
  "af-review-verification-gap": ["109a0551964c2564ff5dc9b73c921c48046e420be7e15a5c40fe81f5c7efac19"],
  "af-setup": [
    "0251f06916ea46d0c5cacfd746de2d4caf18126531630a276027157fff8e6dac",
    "a91c671753d0e5fdd02ec60d5a158b5a75abf0b25dfa1d469f2a7a5268f80115",
    "c86234d5c33f42cfb3fb24e6067e2bd59a3f5dd60a57aee5c2993bd8f1c7a0ec",
    "429cca51afef54ed9311c88e0c6b489610b459050ac985599da5bee04e3408cc",
    "26df46aae3d31c30f6df7fa07cb673ce715defec1297231dba76d596fb37eff6",
    "eee2d29f630d377ccb26f2762800931aac144dec510ce5c32715b76c12eb0506",
    "434bdfc09c1ffc880e308cdab7ea59b97bc2468325e50a82d708fcb0142b0cc9",
    "b04bed9069eaa46022292753fafbc24394d150e89d07d2140e5960bd1838d756",
    "ee5d43324dd94be50e1cdb2471f5ba1d10a84490a367e4fd40866a3651d58bc0",
  ],
  "af-start-code-commit": [
    "e7c368145ade98c236d85b1259cde659a688259c91a16933f38a654067e837e6",
    "e5466dd11fadd481d4aa1ac91d5e4b2257c3f5dde5e13f27d825375c9dc204e3",
  ],
  "af-start-coding": [
    "a30483e11725d8ff41c6e8eae6786a4bb513f0d5de8dee20e0266c79449b6e68",
    REMOVED_RELEASE,
    "4f9a0d5433db334d03f4552bbd7c59e072fc91059d00cac01a058cd975355316",
  ],
  "af-write-requirement": ["7684b86085596442e3ed727451a9ca94d7c55a0c2c7567705b42cae670945ff5"],
};

export interface SyncSkillsOptions {
  sourceDir: string;
  targetDir: string;
  // Skills to install when they are not there; the other bundled skills are only kept up to date.
  installMissing: readonly string[];
  isDryRun?: boolean;
  // Stands in for EARLIER_RELEASE_HASHES, so that a test can act as an app of another age.
  releaseHashes?: Readonly<Record<string, readonly string[]>>;
}

interface SkillMarker {
  hash: string;
  revision: number | null;
}

type SkillAction = "none" | "mark" | "install" | "replace";

interface SkillPlan {
  state: SkillState;
  hasNewVersion: boolean;
  action: SkillAction;
  bundledHash: string;
  bundledRevision: number;
  isOriginUnknown?: true;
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

function listedRevisionOf(hashes: readonly string[], hash: string): number | null {
  const index = hashes.lastIndexOf(hash);
  return index === -1 ? null : index + 1;
}

function bundledRevisionOf(hashes: readonly string[], hash: string): number {
  return listedRevisionOf(hashes, hash) ?? hashes.length + 1;
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function readMarker(directory: string): Promise<SkillMarker | null> {
  try {
    const marker: unknown = JSON.parse(await readFile(join(directory, SKILL_MARKER_FILE), "utf8"));
    if (typeof marker !== "object" || marker === null || !("hash" in marker) || typeof marker.hash !== "string") return null;
    return { hash: marker.hash, revision: "revision" in marker && isRevision(marker.revision) ? marker.revision : null };
  } catch (error) {
    if (isMissingFile(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

function writeMarker(directory: string, { hash, revision }: SkillMarker): Promise<void> {
  return writeFile(join(directory, SKILL_MARKER_FILE), `${JSON.stringify({ hash, revision })}\n`, "utf8");
}

async function planSkill(source: string, target: string, hashes: readonly string[], isWanted: boolean): Promise<SkillPlan | null> {
  const bundledHash = await hashSkill(source);
  const bundled = { bundledHash, bundledRevision: bundledRevisionOf(hashes, bundledHash) };
  const installed = await lstat(target).catch((error: unknown) => {
    if (isMissingFile(error)) return null;
    throw error;
  });
  if (!installed) return isWanted ? { state: "installed", hasNewVersion: false, action: "install", ...bundled } : null;
  if (!installed.isDirectory()) return { state: "edited", hasNewVersion: true, action: "none", ...bundled, isOriginUnknown: true };

  const installedHash = await hashSkill(target);
  const marker = await readMarker(target);
  if (installedHash === bundledHash) {
    const isMarked = marker?.hash === bundledHash && marker.revision !== null && marker.revision >= bundled.bundledRevision;
    return { state: "current", hasNewVersion: false, action: isMarked ? "none" : "mark", ...bundled };
  }

  const isUntouched = installedHash === marker?.hash || hashes.includes(installedHash);
  const originHash = isUntouched ? installedHash : marker?.hash;
  if (originHash === undefined) return { state: "edited", hasNewVersion: true, action: "none", ...bundled, isOriginUnknown: true };

  const markedRevision = marker?.hash === originHash ? marker.revision : null;
  const originRevision = markedRevision ?? listedRevisionOf(hashes, originHash);
  const isNewerThanBundle = originRevision !== null && originRevision > bundled.bundledRevision;
  if (!isUntouched) return { state: "edited", hasNewVersion: originHash !== bundledHash && !isNewerThanBundle, action: "none", ...bundled };
  if (isNewerThanBundle) return { state: "current", hasNewVersion: false, action: "none", ...bundled };
  return { state: "updated", hasNewVersion: false, action: "replace", ...bundled };
}

async function putInPlace(source: string, targetDir: string, name: string, plan: SkillPlan): Promise<void> {
  const target = join(targetDir, name);
  const staging = join(targetDir, SKILL_STAGING_DIR);
  const stagedNew = join(staging, STAGED_NEW_DIR, name);
  const stagedOld = join(staging, STAGED_OLD_DIR, name);
  await mkdir(join(staging, STAGED_NEW_DIR), { recursive: true });
  await mkdir(join(staging, STAGED_OLD_DIR), { recursive: true });
  await cp(source, stagedNew, { recursive: true });
  await writeMarker(stagedNew, { hash: plan.bundledHash, revision: plan.bundledRevision });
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
    const hashes = (options.releaseHashes ?? EARLIER_RELEASE_HASHES)[name] ?? [];
    const plan = await planSkill(source, target, hashes, options.installMissing.includes(name));
    if (!plan) return null;
    if (!options.isDryRun && plan.action === "mark") await writeMarker(target, { hash: plan.bundledHash, revision: plan.bundledRevision });
    if (!options.isDryRun && (plan.action === "install" || plan.action === "replace")) await putInPlace(source, options.targetDir, name, plan);
    return { name, state: plan.state, hasNewVersion: plan.hasNewVersion, detail: null, ...(plan.isOriginUnknown && { isOriginUnknown: true }) };
  } catch (error) {
    return { name, state: "failed", hasNewVersion: false, detail: messageOf(error) };
  }
}

// Brings the bundled skills into the user's skills folder. Only a skill whose content is provably
// Agent Fleet's own is ever replaced; anything else is left alone and reported.
export async function syncSkills(options: SyncSkillsOptions): Promise<SkillsReport> {
  const report: SkillsReport = { directory: options.targetDir, skills: [], error: null, installsWhenMissing: options.installMissing };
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
