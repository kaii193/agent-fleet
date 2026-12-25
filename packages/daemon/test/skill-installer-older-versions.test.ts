import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const OLDER_SKILLS_DIR = join(import.meta.dirname, "fixtures", "older-skills");
const OLDER_VERSIONS = [
  { name: "af-fleet-task", commit: "7032988", hash: "18ea3b8c746d04f3e888da4250a32fe2ef6f4e3bac19e5177d12984c37082fa3" },
  { name: "af-setup", commit: "4bc8d76", hash: "c86234d5c33f42cfb3fb24e6067e2bd59a3f5dd60a57aee5c2993bd8f1c7a0ec" },
];

let targetDir: string;

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-older-skills-"));
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

describe("an unedited copy from an installer older than 871eecb", () => {
  it.each(OLDER_VERSIONS)("updates $name from $commit, which has no marker", async ({ name, hash }) => {
    const installed = join(targetDir, name);
    cpSync(join(OLDER_SKILLS_DIR, name), installed, { recursive: true });
    expect(await hashSkill(installed)).toBe(hash);

    const { skills } = await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [] });

    expect(skills).toEqual([{ name, state: "updated", hasNewVersion: false, detail: null }]);
    expect(await hashSkill(installed)).toBe(await hashSkill(join(BUNDLED_SKILLS_DIR, name)));
    expect(existsSync(join(installed, SKILL_MARKER_FILE))).toBe(true);
  });
});
