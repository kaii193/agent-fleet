// An older app never overwrites newer skills. Syncs a newer and then an older bundle into a temporary
// folder, then starts a real daemon of its own over a copy that is newer than its bundle.
// Run: node scripts/e2e/skill-bundle-order-check.ts
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DaemonInfo, SkillStatus } from "@agent-fleet/shared";
import { BUNDLED_SKILLS_DIR, EARLIER_RELEASE_HASHES, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../../packages/daemon/src/skill-installer.ts";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

interface InstalledCopy {
  contentHash: string;
  marker: string;
}

const ROOT = resolve(import.meta.dirname, "..", "..");
const DAEMON_ENTRY = join(ROOT, "packages", "daemon", "src", "main.ts");
const OLDER_BUNDLE = join(ROOT, "packages", "daemon", "test", "fixtures", "older-skills");
const NEWER_COPY = "af-setup";
const OLDER_COPY = "af-fleet-task";
const NAMES = [NEWER_COPY, OLDER_COPY];
const README_ROW_START = "| Mới hơn bản trong app";
const SHORT_HASH_LENGTH = 12;
const DAEMON_TIMEOUT_MS = 20_000;
const POLL_MS = 100;

const work = mkdtempSync(join(tmpdir(), "agent-fleet-skill-order-check-"));
const results: boolean[] = [];

function check(name: string, passed: boolean): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}`);
}

async function readCopy(skillsDir: string, name: string): Promise<InstalledCopy> {
  const directory = join(skillsDir, name);
  return { contentHash: await hashSkill(directory), marker: readFileSync(join(directory, SKILL_MARKER_FILE), "utf8").trim() };
}

async function printCopy(moment: string, skillsDir: string, name: string, status?: SkillStatus): Promise<InstalledCopy> {
  const copy = await readCopy(skillsDir, name);
  console.log(`   ${moment}: ${name} state=${status?.state ?? "-"} content=${copy.contentHash.slice(0, SHORT_HASH_LENGTH)} marker=${copy.marker}`);
  return copy;
}

const statusOf = (skills: readonly SkillStatus[] | undefined, name: string) => skills?.find((skill) => skill.name === name);

async function listOlderHashes(name: string): Promise<readonly string[]> {
  const hashes = EARLIER_RELEASE_HASHES[name] ?? [];
  return hashes.slice(0, hashes.lastIndexOf(await hashSkill(join(OLDER_BUNDLE, name))) + 1);
}

async function checkSyncOrder(): Promise<void> {
  console.log("== A newer bundle, an older bundle, then the newer one again, into one folder");
  const olderHashes = Object.fromEntries(await Promise.all(NAMES.map(async (name) => [name, await listOlderHashes(name)] as const)));
  const syncOlder = (targetDir: string) => syncSkills({ sourceDir: OLDER_BUNDLE, targetDir, installMissing: NAMES, releaseHashes: olderHashes });
  const syncNewer = (targetDir: string) => syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: NAMES });

  for (const name of NAMES) {
    const keptDir = join(work, "newer-first", name);
    const before = await printCopy("newer bundle", keptDir, name, statusOf((await syncNewer(keptDir)).skills, name));
    const olderStatus = statusOf((await syncOlder(keptDir)).skills, name);
    const after = await printCopy("older bundle", keptDir, name, olderStatus);
    check(`the older bundle keeps the newer ${name} and its marker`, isDeepStrictEqual(after, before) && olderStatus?.state === "current");

    const updatedDir = join(work, "older-first", name);
    await printCopy("older bundle", updatedDir, name, statusOf((await syncOlder(updatedDir)).skills, name));
    const newerStatus = statusOf((await syncNewer(updatedDir)).skills, name);
    const updated = await printCopy("newer bundle", updatedDir, name, newerStatus);
    check(`the newer bundle updates the older ${name}`, isDeepStrictEqual(updated, before) && newerStatus?.state === "updated");
  }
}

async function waitUntil(what: string, isTrue: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + DAEMON_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isTrue()) return;
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function environmentOf(home: string, skillsDir: string, pipe: string): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_"));
  return {
    ...Object.fromEntries(inherited),
    USERPROFILE: home,
    HOME: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    AGENT_FLEET_DATA_DIR: join(home, "data"),
    AGENT_FLEET_SKILLS_DIR: skillsDir,
    AGENT_FLEET_PIPE: pipe,
    AGENT_FLEET_CLAUDE: "agent-fleet-no-such-claude",
    AGENT_FLEET_GH: "agent-fleet-no-such-gh",
    AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
    AGENT_FLEET_SWEEP_MINUTES: "0",
    AGENT_FLEET_PR_REVIEW_MINUTES: "0",
  };
}

async function readReportOfNewDaemon(home: string, skillsDir: string): Promise<DaemonInfo["skills"]> {
  const pipe = `\\\\.\\pipe\\agent-fleet-skill-order-${process.pid}-${Date.now()}`;
  const daemon = spawn(process.execPath, [DAEMON_ENTRY], { env: environmentOf(home, skillsDir, pipe), stdio: "ignore" });
  const hasEnded = () => daemon.exitCode !== null || daemon.signalCode !== null;
  console.log(`   daemon process ${daemon.pid}, pipe ${pipe}`);
  try {
    await waitUntil("the daemon", () => isDaemonListening(pipe));
    return ((await requestDaemon(pipe, "getDaemonInfo")) as DaemonInfo).skills;
  } finally {
    await requestDaemon(pipe, "shutdown").catch(() => undefined);
    await waitUntil("the daemon to end", hasEnded).catch(() => daemon.kill());
  }
}

async function putUneditedCopy(skillsDir: string, name: string, sourceDir: string, extraText: string, revision: number): Promise<void> {
  const directory = join(skillsDir, name);
  cpSync(join(sourceDir, name), directory, { recursive: true });
  const skillFile = join(directory, "SKILL.md");
  writeFileSync(skillFile, `${readFileSync(skillFile, "utf8")}${extraText}`);
  writeFileSync(join(directory, SKILL_MARKER_FILE), `${JSON.stringify({ hash: await hashSkill(directory), revision })}\n`);
}

async function checkDaemonStart(): Promise<void> {
  console.log("\n== A real daemon starts over a copy from a newer app and a copy from an older one");
  const home = join(work, "home");
  const skillsDir = join(home, ".claude", "skills");
  mkdirSync(skillsDir, { recursive: true });
  const nextRevision = (EARLIER_RELEASE_HASHES[NEWER_COPY]?.length ?? 0) + 1;
  await putUneditedCopy(skillsDir, NEWER_COPY, BUNDLED_SKILLS_DIR, "\nA line of the next release.\n", nextRevision);
  await putUneditedCopy(skillsDir, OLDER_COPY, OLDER_BUNDLE, "", (await listOlderHashes(OLDER_COPY)).length);
  const newerBefore = await printCopy("before", skillsDir, NEWER_COPY);
  await printCopy("before", skillsDir, OLDER_COPY);

  const report = await readReportOfNewDaemon(home, skillsDir);

  const newerStatus = statusOf(report?.skills, NEWER_COPY);
  const olderStatus = statusOf(report?.skills, OLDER_COPY);
  const newerAfter = await printCopy("after ", skillsDir, NEWER_COPY, newerStatus);
  const olderAfter = await printCopy("after ", skillsDir, OLDER_COPY, olderStatus);
  check(`the daemon keeps the newer ${NEWER_COPY} and its marker`, isDeepStrictEqual(newerAfter, newerBefore));
  check("the daemon reports it as current, with no new version", isDeepStrictEqual(newerStatus, { name: NEWER_COPY, state: "current", hasNewVersion: false, detail: null }));
  check(`the daemon still updates the older ${OLDER_COPY}`, olderStatus?.state === "updated" && olderAfter.contentHash === (await hashSkill(join(BUNDLED_SKILLS_DIR, OLDER_COPY))));
}

function checkReadme(): void {
  console.log("\n== The table in skills/README.md");
  const row = readFileSync(join(ROOT, "skills", "README.md"), "utf8").split(/\r?\n/).find((line) => line.startsWith(README_ROW_START));
  console.log(`   ${row ?? "no such row"}`);
  check("a row says that a newer copy is kept", row?.includes("Giữ nguyên") === true);
}

try {
  await checkSyncOrder();
  await checkDaemonStart();
  checkReadme();
} catch (error) {
  results.push(false);
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await deleteTemporaryFolder(work);
}

const hasPassed = results.every(Boolean);
console.log(`\n${hasPassed ? "PASS" : "FAIL"}`);
process.exit(hasPassed ? 0 : 1);
