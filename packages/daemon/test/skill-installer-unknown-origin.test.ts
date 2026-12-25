import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const NAME = "af-fleet-task";
const OLDER_COPY = join(import.meta.dirname, "fixtures", "older-skills", NAME);

let targetDir: string;
let installed: string;

const readFiles = () => Object.fromEntries(readdirSync(installed).sort().map((file) => [file, readFileSync(join(installed, file), "utf8")]));
const addOwnLine = () => appendFileSync(join(installed, "SKILL.md"), "one more line\n");
const writeMarker = (content: string) => writeFileSync(join(installed, SKILL_MARKER_FILE), content);

async function syncInstalledCopy() {
  const before = readFiles();
  const { skills } = await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [] });
  return { before, after: readFiles(), skills };
}

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-unknown-skills-"));
  installed = join(targetDir, NAME);
  cpSync(OLDER_COPY, installed, { recursive: true });
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

describe("a kept copy", () => {
  it("is of unknown origin when it has no marker and matches no version, and its files stay", async () => {
    addOwnLine();
    const { before, after, skills } = await syncInstalledCopy();
    expect(skills).toEqual([{ name: NAME, state: "edited", hasNewVersion: true, detail: null, isOriginUnknown: true }]);
    expect(after).toEqual(before);
  });

  it("is of unknown origin when its marker is broken", async () => {
    addOwnLine();
    writeMarker("{ broken");
    const { before, after, skills } = await syncInstalledCopy();
    expect(skills).toEqual([{ name: NAME, state: "edited", hasNewVersion: true, detail: null, isOriginUnknown: true }]);
    expect(after).toEqual(before);
  });

  it("is of unknown origin when a file stands where the folder should be", async () => {
    rmSync(installed, { recursive: true });
    writeFileSync(installed, "a file in the way\n");
    const { skills } = await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [] });
    expect(skills).toEqual([{ name: NAME, state: "edited", hasNewVersion: true, detail: null, isOriginUnknown: true }]);
    expect(readFileSync(installed, "utf8")).toBe("a file in the way\n");
  });

  it("is edited, not unknown, when its marker proves the change", async () => {
    writeMarker(JSON.stringify({ hash: await hashSkill(installed) }));
    addOwnLine();
    const { before, after, skills } = await syncInstalledCopy();
    expect(skills).toEqual([{ name: NAME, state: "edited", hasNewVersion: true, detail: null }]);
    expect(after).toEqual(before);
  });
});
