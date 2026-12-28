import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, EARLIER_RELEASE_HASHES, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const NAME = "af-start-coding";
// The table of the apps built from master before the second entry was removed.
const MASTER_TABLE = {
  [NAME]: [
    "a30483e11725d8ff41c6e8eae6786a4bb513f0d5de8dee20e0266c79449b6e68",
    "470430eaeda7d89a494b3e6ef9bab2fa28543ec8a74581ae4d1e3b72cfae0f3d",
    "4f9a0d5433db334d03f4552bbd7c59e072fc91059d00cac01a058cd975355316",
  ],
};

let work: string;
let currentBundle: string;
let nextBundle: string;
let targetDir: string;
let installed: string;

const readMarkerText = () => readFileSync(join(installed, SKILL_MARKER_FILE), "utf8");
const readRevision = () => (JSON.parse(readMarkerText()) as { revision: number }).revision;

async function syncNextRelease() {
  const nextHash = await hashSkill(join(nextBundle, NAME));
  const releaseHashes = { [NAME]: [...(EARLIER_RELEASE_HASHES[NAME] ?? []), nextHash] };
  return syncSkills({ sourceDir: nextBundle, targetDir, installMissing: [NAME], releaseHashes });
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-revision-place-"));
  currentBundle = join(work, "current");
  nextBundle = join(work, "next");
  targetDir = join(work, "home", "skills");
  installed = join(targetDir, NAME);
  for (const bundle of [currentBundle, nextBundle]) cpSync(join(BUNDLED_SKILLS_DIR, NAME), join(bundle, NAME), { recursive: true });
  appendFileSync(join(nextBundle, NAME, "SKILL.md"), "a line of the next release\n");
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("the revision of af-start-coding", () => {
  it("is 3 for the current release and 4 for the next one", async () => {
    const first = await syncSkills({ sourceDir: currentBundle, targetDir, installMissing: [NAME] });
    expect(first.skills).toEqual([{ name: NAME, state: "installed", hasNewVersion: false, detail: null }]);
    expect(readRevision()).toBe(3);

    const next = await syncNextRelease();
    expect(next.skills).toEqual([{ name: NAME, state: "updated", hasNewVersion: false, detail: null }]);
    expect(readRevision()).toBe(4);
  });

  it("makes an app with master's three-entry table keep the next release", async () => {
    await syncSkills({ sourceDir: currentBundle, targetDir, installMissing: [NAME] });
    await syncNextRelease();
    const nextHash = await hashSkill(join(nextBundle, NAME));
    const markerBefore = readMarkerText();

    const { skills } = await syncSkills({ sourceDir: currentBundle, targetDir, installMissing: [NAME], releaseHashes: MASTER_TABLE });

    expect(skills).toEqual([{ name: NAME, state: "current", hasNewVersion: false, detail: null }]);
    expect(await hashSkill(installed)).toBe(nextHash);
    expect(readMarkerText()).toBe(markerBefore);
  });
});
