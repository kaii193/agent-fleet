// Every version of an af- skill that install.mjs could have copied without a marker must be in
// EARLIER_RELEASE_HASHES, and the table may hold nothing else. The versions this branch released must
// be there in the order of their release. The place kept for a removed version is skipped. Reads the
// history of every branch, changes nothing.
// Run: node scripts/e2e/skill-history-check.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { EARLIER_RELEASE_HASHES, hashSkill, REMOVED_RELEASE } from "../../packages/daemon/src/skill-installer.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

type InstallerKind = "copied without a marker" | "before install.mjs existed" | "marked by its own installer";

interface SkillTree {
  name: string;
  treeId: string;
  commits: string[];
}

interface SkillVersion {
  name: string;
  hash: string;
  commits: string[];
  installers: InstallerKind[];
  isRequired: boolean;
  isInTable: boolean;
}

const ROOT = resolve(import.meta.dirname, "..", "..");
const INSTALL_SCRIPT = "scripts/install.mjs";
const MARKING_INSTALLER_CALL = "syncSkills";
const ASKED_HASH = "18ea3b8c746d04f3e888da4250a32fe2ef6f4e3bac19e5177d12984c37082fa3";
const SHORT_COMMIT_LENGTH = 7;
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

const git = (...args: string[]): Buffer => execFileSync("git", args, { cwd: ROOT, maxBuffer: MAX_GIT_OUTPUT_BYTES });
const gitLines = (...args: string[]): string[] => git(...args).toString("utf8").split("\n").filter(Boolean);
const shorten = (commit: string) => commit.slice(0, SHORT_COMMIT_LENGTH);
const isInTable = (name: string, hash: string) => EARLIER_RELEASE_HASHES[name]?.includes(hash) === true;

function listSkillTrees(commits: readonly string[]): SkillTree[] {
  const trees = new Map<string, SkillTree>();
  for (const commit of commits) {
    for (const line of gitLines("ls-tree", "-d", commit, "skills/")) {
      const [, treeId, name] = /^\d+ tree (\w+)\tskills\/(af-[\w-]+)$/.exec(line) ?? [];
      if (!treeId || !name) continue;
      const key = `${name} ${treeId}`;
      const known = trees.get(key) ?? { name, treeId, commits: [] };
      trees.set(key, { ...known, commits: [...known.commits, commit] });
    }
  }
  return [...trees.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function installerKindAt(commit: string): InstallerKind {
  if (gitLines("ls-tree", commit, INSTALL_SCRIPT).length === 0) return "before install.mjs existed";
  const isMarking = git("show", `${commit}:${INSTALL_SCRIPT}`).includes(MARKING_INSTALLER_CALL);
  return isMarking ? "marked by its own installer" : "copied without a marker";
}

async function hashTree(treeId: string, directory: string): Promise<string> {
  mkdirSync(directory, { recursive: true });
  for (const path of gitLines("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", treeId)) {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git("show", `${treeId}:${path}`));
  }
  return hashSkill(directory);
}

function describeVersion(version: SkillVersion): string {
  const place = version.isInTable ? "in the table" : version.isRequired ? "MISSING from the table" : "not in the table, recognised by its marker";
  return `${version.name} ${version.hash} — first at ${shorten(version.commits.at(-1) ?? "")}, seen in ${version.commits.length} commits — ${version.installers.join(" / ")} — ${place}`;
}

function listReleasedHashes(name: string, known: readonly SkillVersion[]): string[] {
  const released: string[] = [];
  for (const commit of gitLines("log", "--first-parent", "--reverse", "--format=%H", "HEAD", "--", `skills/${name}`)) {
    const hash = known.find((version) => version.name === name && version.commits.includes(commit))?.hash;
    if (hash && hash !== released.at(-1)) released.push(hash);
  }
  return released;
}

function findMisplaced(name: string, released: readonly string[]): string[] {
  const listed = EARLIER_RELEASE_HASHES[name] ?? [];
  const misplaced: string[] = [];
  let nextIndex = 0;
  for (const hash of released) {
    const index = listed.indexOf(hash, nextIndex);
    if (index === -1) misplaced.push(`${name} ${hash}`);
    else nextIndex = index + 1;
  }
  return misplaced;
}

const commits = gitLines("log", "--all", "--full-history", "--format=%H", "--", "skills");
const installerKinds = new Map(commits.map((commit) => [commit, installerKindAt(commit)] as const));
const versions: SkillVersion[] = [];
const unreadable: string[] = [];
const work = mkdtempSync(join(tmpdir(), "agent-fleet-skill-history-"));
try {
  for (const tree of listSkillTrees(commits)) {
    try {
      const hash = await hashTree(tree.treeId, join(work, tree.name, tree.treeId));
      const installers = [...new Set(tree.commits.flatMap((commit) => installerKinds.get(commit) ?? []))];
      const isRequired = installers.some((kind) => kind !== "marked by its own installer");
      versions.push({ name: tree.name, hash, commits: tree.commits, installers, isRequired, isInTable: isInTable(tree.name, hash) });
    } catch (error) {
      unreadable.push(`${tree.name} at ${tree.commits.map(shorten).join(", ")}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
} finally {
  await deleteTemporaryFolder(work);
}

const missing = versions.filter((version) => version.isRequired && !version.isInTable);
const tableEntries = Object.entries(EARLIER_RELEASE_HASHES).flatMap(([name, hashes]) =>
  hashes.filter((hash) => hash !== REMOVED_RELEASE).map((hash) => ({ name, hash })),
);
const unmatched = tableEntries.filter(({ name, hash }) => !versions.some((version) => version.name === name && version.hash === hash));
const skillNames = [...new Set(versions.map((version) => version.name))];
const releases = skillNames.map((name) => ({ name, hashes: listReleasedHashes(name, versions) }));
const misplaced = releases.flatMap(({ name, hashes }) => findMisplaced(name, hashes));
const asked = versions.filter((version) => version.hash === ASKED_HASH);
const isAskedInTable = tableEntries.some(({ hash }) => hash === ASKED_HASH);

for (const version of versions) console.log(describeVersion(version));
console.log(`\ncommits read: ${commits.length}, distinct versions: ${versions.length}, skills: ${skillNames.length}, hashes in the table: ${tableEntries.length}`);
console.log(`missing hashes: ${missing.length}`);
console.log(`unreadable versions: ${unreadable.length}`);
for (const line of unreadable) console.log(`   ${line}`);
console.log(`table hashes that match no version: ${unmatched.length}`);
for (const { name, hash } of unmatched) console.log(`   ${name} ${hash}`);
console.log(`versions released on this branch: ${releases.reduce((total, { hashes }) => total + hashes.length, 0)}, missing or out of order in the table: ${misplaced.length}`);
for (const line of misplaced) console.log(`   ${line}`);
console.log(`${ASKED_HASH}: ${asked.length > 0 ? asked.map((version) => `matches ${version.name} at ${version.commits.map(shorten).join(", ")}`).join("; ") : "no match"}; ${isAskedInTable ? "in the table" : "not in the table"}`);

const hasPassed = versions.length > 0 && missing.length === 0 && unreadable.length === 0 && unmatched.length === 0 && misplaced.length === 0;
console.log(hasPassed ? "PASS" : "FAIL");
process.exit(hasPassed ? 0 : 1);
