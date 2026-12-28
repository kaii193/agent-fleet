import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const NAME = "af-start-coding";
const FIRST_RELEASE = join(import.meta.dirname, "fixtures", "older-skills", NAME);
const FIRST_RELEASE_HASH = "a30483e11725d8ff41c6e8eae6786a4bb513f0d5de8dee20e0266c79449b6e68";
const BUNDLED = join(BUNDLED_SKILLS_DIR, NAME);
const REVISION_IN_EARLIER_MARKERS = 3;

let targetDir: string;
let installed: string;
let marker: string;

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-release-table-"));
  installed = join(targetDir, NAME);
  marker = join(installed, SKILL_MARKER_FILE);
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

const sync = () => syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [] });

describe("af-start-coding in the release table", () => {
  it("updates an unedited copy of the first release", async () => {
    cpSync(FIRST_RELEASE, installed, { recursive: true });
    expect(await hashSkill(installed)).toBe(FIRST_RELEASE_HASH);

    const { skills } = await sync();

    expect(skills).toEqual([{ name: NAME, state: "updated", hasNewVersion: false, detail: null }]);
    expect(await hashSkill(installed)).toBe(await hashSkill(BUNDLED));
  });

  it("keeps a copy of the first release that the user edited", async () => {
    cpSync(FIRST_RELEASE, installed, { recursive: true });
    appendFileSync(join(installed, "SKILL.md"), "My own rule.\n");
    const editedHash = await hashSkill(installed);

    const { skills } = await sync();

    expect(skills).toMatchObject([{ name: NAME, state: "edited" }]);
    expect(await hashSkill(installed)).toBe(editedHash);
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves a current copy alone when its marker holds the revision from the longer table", async () => {
    cpSync(BUNDLED, installed, { recursive: true });
    const markerText = `${JSON.stringify({ hash: await hashSkill(BUNDLED), revision: REVISION_IN_EARLIER_MARKERS })}\n`;
    writeFileSync(marker, markerText);

    const { skills } = await sync();

    expect(skills).toEqual([{ name: NAME, state: "current", hasNewVersion: false, detail: null }]);
    expect(readFileSync(marker, "utf8")).toBe(markerText);
  });
});
