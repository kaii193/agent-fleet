import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, EARLIER_RELEASE_HASHES, hashSkill, REMOVED_RELEASE, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const NAME = "af-start-coding";
const FIRST_RELEASE = join(import.meta.dirname, "fixtures", "older-skills", NAME);
const REMOVED_REVISION = 2;

let targetDir: string;
let installed: string;

const sync = async () => (await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [] })).skills;

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-revision-keeps-"));
  installed = join(targetDir, NAME);
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

describe("a first release of af-start-coding", () => {
  beforeEach(() => cpSync(FIRST_RELEASE, installed, { recursive: true }));

  it("is updated to revision 3 when nobody edited it", async () => {
    expect(await sync()).toEqual([{ name: NAME, state: "updated", hasNewVersion: false, detail: null }]);
    const bundledHash = await hashSkill(join(BUNDLED_SKILLS_DIR, NAME));
    expect(await hashSkill(installed)).toBe(bundledHash);
    expect(JSON.parse(readFileSync(join(installed, SKILL_MARKER_FILE), "utf8"))).toEqual({ hash: bundledHash, revision: 3 });
  });

  it("is kept when its owner edited it", async () => {
    appendFileSync(join(installed, "SKILL.md"), "my own line\n");
    const before = await hashSkill(installed);
    expect(await sync()).toMatchObject([{ name: NAME, state: "edited", hasNewVersion: true }]);
    expect(await hashSkill(installed)).toBe(before);
  });
});

describe("the place of the removed entry", () => {
  const OWN_CONTENT = "a skill of my own\n";

  beforeEach(() => {
    mkdirSync(installed);
    writeFileSync(join(installed, "SKILL.md"), OWN_CONTENT);
  });

  it("holds no content hash", () => {
    expect(EARLIER_RELEASE_HASHES[NAME]?.[REMOVED_REVISION - 1]).toBe(REMOVED_RELEASE);
    expect(REMOVED_RELEASE).not.toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not recognise other content without a marker", async () => {
    expect(await sync()).toEqual([{ name: NAME, state: "edited", hasNewVersion: true, detail: null, isOriginUnknown: true }]);
    expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toBe(OWN_CONTENT);
  });

  it("does not recognise other content whose marker names that place", async () => {
    writeFileSync(join(installed, SKILL_MARKER_FILE), JSON.stringify({ hash: REMOVED_RELEASE, revision: REMOVED_REVISION }));
    expect(await sync()).toMatchObject([{ name: NAME, state: "edited" }]);
    expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toBe(OWN_CONTENT);
  });
});
