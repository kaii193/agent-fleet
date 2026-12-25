import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillUpdatesOf, type SkillsReport, type SkillStatus } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, DEFAULT_SKILL_NAMES, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const OPTIONAL_SKILL = "af-frontend-patterns";
const DEFAULT_SKILL = "af-debugging";
const OWN_CONTENT = "my own rules\n";
const BUNDLED_SKILL_NAMES = readdirSync(BUNDLED_SKILLS_DIR).filter((name) => name.startsWith("af-"));

let targetDir: string;

const syncDefaults = () => syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: DEFAULT_SKILL_NAMES });
const statusOf = (report: SkillsReport, name: string) => report.skills.find((skill) => skill.name === name);
const skillFile = (name: string) => join(targetDir, name, "SKILL.md");
const deleteSkill = (name: string) => rmSync(join(targetDir, name), { recursive: true });

function putUnknownCopy(name: string): void {
  mkdirSync(join(targetDir, name));
  writeFileSync(skillFile(name), OWN_CONTENT);
}

function putEditedCopy(name: string): void {
  putUnknownCopy(name);
  writeFileSync(join(targetDir, name, SKILL_MARKER_FILE), JSON.stringify({ hash: "hash of an older version" }));
}

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-optional-advice-"));
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

describe("the advice for a kept skill", () => {
  it("is a restart for exactly the default skills, and the installer for every other bundled skill", async () => {
    BUNDLED_SKILL_NAMES.forEach(putEditedCopy);
    const updates = skillUpdatesOf(await syncDefaults());
    const restartNames = updates.filter((update) => update.isReinstalledOnStart).flatMap((update) => update.names);
    const installerNames = updates.filter((update) => !update.isReinstalledOnStart).flatMap((update) => update.names);
    expect(restartNames.toSorted()).toEqual(DEFAULT_SKILL_NAMES.toSorted());
    expect(installerNames.toSorted()).toEqual(BUNDLED_SKILL_NAMES.filter((name) => !DEFAULT_SKILL_NAMES.includes(name)).toSorted());
    expect(installerNames).not.toEqual([]);
  });

  it("keeps edited, unknown, default and optional skills in separate groups", async () => {
    putEditedCopy("af-setup");
    putEditedCopy(OPTIONAL_SKILL);
    putUnknownCopy(DEFAULT_SKILL);
    putUnknownCopy("af-create-pr");
    expect(skillUpdatesOf(await syncDefaults())).toEqual([
      { names: ["af-setup"], isOriginUnknown: false, isReinstalledOnStart: true },
      { names: [OPTIONAL_SKILL], isOriginUnknown: false, isReinstalledOnStart: false },
      { names: [DEFAULT_SKILL], isOriginUnknown: true, isReinstalledOnStart: true },
      { names: ["af-create-pr"], isOriginUnknown: true, isReinstalledOnStart: false },
    ]);
  });

  it("is the installer for every skill when an older daemon does not say what it reinstalls", () => {
    const edited: SkillStatus = { name: DEFAULT_SKILL, state: "edited", hasNewVersion: true, detail: null };
    expect(skillUpdatesOf({ directory: targetDir, skills: [edited], error: null })).toEqual([{ names: [DEFAULT_SKILL], isOriginUnknown: false, isReinstalledOnStart: false }]);
  });

  it("is not given for a skill without a new version, nor for one that is not kept", () => {
    const seen: SkillStatus = { name: DEFAULT_SKILL, state: "edited", hasNewVersion: false, detail: null };
    const current: SkillStatus = { name: OPTIONAL_SKILL, state: "current", hasNewVersion: false, detail: null };
    expect(skillUpdatesOf({ directory: targetDir, skills: [seen, current], error: null, installsWhenMissing: DEFAULT_SKILL_NAMES })).toEqual([]);
  });
});

describe("a start after the folder of an edited skill is deleted", () => {
  it("does not put an optional skill back", async () => {
    putEditedCopy(OPTIONAL_SKILL);
    expect(statusOf(await syncDefaults(), OPTIONAL_SKILL)?.state).toBe("edited");
    expect(readFileSync(skillFile(OPTIONAL_SKILL), "utf8")).toBe(OWN_CONTENT);

    deleteSkill(OPTIONAL_SKILL);
    expect(statusOf(await syncDefaults(), OPTIONAL_SKILL)).toBeUndefined();
    expect(existsSync(join(targetDir, OPTIONAL_SKILL))).toBe(false);
  });

  it("installs a default skill again", async () => {
    putEditedCopy(DEFAULT_SKILL);
    expect(statusOf(await syncDefaults(), DEFAULT_SKILL)?.state).toBe("edited");
    expect(readFileSync(skillFile(DEFAULT_SKILL), "utf8")).toBe(OWN_CONTENT);

    deleteSkill(DEFAULT_SKILL);
    expect(statusOf(await syncDefaults(), DEFAULT_SKILL)?.state).toBe("installed");
    expect(readFileSync(skillFile(DEFAULT_SKILL), "utf8")).toBe(readFileSync(join(BUNDLED_SKILLS_DIR, DEFAULT_SKILL, "SKILL.md"), "utf8"));
  });
});
