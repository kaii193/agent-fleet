import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDaemonConfig } from "../src/config.ts";
import { BUNDLED_SKILLS_DIR, DEFAULT_SKILL_NAMES, hashSkill, SKILL_MARKER_FILE, SKILL_STAGING_DIR, syncSkills } from "../src/skill-installer.ts";

let work: string;
let sourceDir: string;
let targetDir: string;

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const read = (path: string) => readFileSync(join(targetDir, path), "utf8");
const sync = (extra: { isDryRun?: boolean } = {}) => syncSkills({ sourceDir, targetDir, installMissing: ["af-one"], ...extra });

async function installOlderVersion(name: string, files: Record<string, string>): Promise<void> {
  write(join(targetDir, name), files);
  write(join(targetDir, name), { [SKILL_MARKER_FILE]: JSON.stringify({ hash: await hashSkill(join(targetDir, name)) }) });
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-skills-"));
  sourceDir = join(work, "bundle");
  targetDir = join(work, "home", "skills");
  write(sourceDir, { "af-one/SKILL.md": "one v2\n", "af-one/references/new.md": "new\n", "af-two/SKILL.md": "two v2\n", "README.md": "not a skill\n" });
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("syncSkills", () => {
  it("installs only the wanted skills that are missing, and changes nothing the second time", async () => {
    expect((await sync()).skills).toEqual([{ name: "af-one", state: "installed", hasNewVersion: false, detail: null }]);
    expect(readdirSync(targetDir)).toEqual(["af-one"]);
    expect((await sync()).skills.map((skill) => skill.state)).toEqual(["current"]);
  });

  it("replaces an older version nobody changed, with the files the new one no longer has", async () => {
    await installOlderVersion("af-two", { "SKILL.md": "two v1\n", "references/gone.md": "old\n" });
    expect((await sync()).skills.find((skill) => skill.name === "af-two")?.state).toBe("updated");
    expect(read("af-two/SKILL.md")).toBe("two v2\n");
    expect(existsSync(join(targetDir, "af-two", "references"))).toBe(false);
    expect(existsSync(join(targetDir, SKILL_STAGING_DIR))).toBe(false);
  });

  it("keeps a changed skill, and says so only while there is a version its owner has not seen", async () => {
    await installOlderVersion("af-one", { "SKILL.md": "one v1\n" });
    write(targetDir, { "af-one/SKILL.md": "mine\n" });
    expect((await sync()).skills[0]).toEqual({ name: "af-one", state: "edited", hasNewVersion: true, detail: null });
    expect(read("af-one/SKILL.md")).toBe("mine\n");

    write(targetDir, { [`af-one/${SKILL_MARKER_FILE}`]: JSON.stringify({ hash: await hashSkill(join(sourceDir, "af-one")) }) });
    expect((await sync()).skills[0]).toMatchObject({ state: "edited", hasNewVersion: false });
  });

  it("treats a skill with an added file, no marker or a broken marker as changed", async () => {
    write(targetDir, { "af-one/SKILL.md": "one v2\n", "af-one/references/new.md": "new\n", "af-one/mine.md": "mine\n" });
    write(targetDir, { "af-two/SKILL.md": "two v1\n", [`af-two/${SKILL_MARKER_FILE}`]: "{ broken" });
    expect((await sync()).skills.map((skill) => [skill.state, skill.hasNewVersion])).toEqual([["edited", true], ["edited", true]]);
  });

  it("adopts an equal copy that has no marker, whatever its line endings", async () => {
    write(targetDir, { "af-one/SKILL.md": "one v2\r\n", "af-one/references/new.md": "new\r\n" });
    expect((await sync()).skills[0]?.state).toBe("current");
    expect(existsSync(join(targetDir, "af-one", SKILL_MARKER_FILE))).toBe(true);
  });

  it("leaves a linked skill and other folders alone", async () => {
    write(work, { "elsewhere/SKILL.md": "linked\n" });
    write(targetDir, { "my-own/SKILL.md": "own\n" });
    symlinkSync(join(work, "elsewhere"), join(targetDir, "af-one"), "junction");
    expect((await sync()).skills[0]).toMatchObject({ state: "edited", hasNewVersion: true });
    expect(readdirSync(join(work, "elsewhere"))).toEqual(["SKILL.md"]);
    expect(readdirSync(join(targetDir, "my-own"))).toEqual(["SKILL.md"]);
  });

  it("puts back the copy that a replace cut short left in staging", async () => {
    write(targetDir, { [`${SKILL_STAGING_DIR}/old/af-two/SKILL.md`]: "two v2\n" });
    expect((await sync()).skills.find((skill) => skill.name === "af-two")?.state).toBe("current");
    expect(read("af-two/SKILL.md")).toBe("two v2\n");
  });

  it("reports a folder it cannot use, and a bundle without skills, instead of throwing", async () => {
    write(join(work, "home"), { skills: "a file in the way" });
    expect((await sync()).error).toBeTruthy();
    expect((await syncSkills({ sourceDir: join(work, "missing"), targetDir: join(work, "other"), installMissing: [] })).error).toContain("missing");
  });

  it("writes nothing on a dry run", async () => {
    expect((await sync({ isDryRun: true })).skills.map((skill) => skill.state)).toEqual(["installed"]);
    expect(existsSync(targetDir)).toBe(false);
  });
});

describe("the bundled skills", () => {
  it("hold every default skill", () => {
    expect(DEFAULT_SKILL_NAMES.filter((name) => !existsSync(join(BUNDLED_SKILLS_DIR, name, "SKILL.md")))).toEqual([]);
  });
});

describe("loadDaemonConfig", () => {
  it.each([
    ["the user's own daemon", {}, true],
    ["a daemon with only its own data folder", { AGENT_FLEET_DATA_DIR: "C:/tmp/data" }, false],
    ["a daemon with its own data and skills folders", { AGENT_FLEET_DATA_DIR: "C:/tmp/data", AGENT_FLEET_SKILLS_DIR: "C:/tmp/skills" }, true],
  ])("decides whether %s installs skills", (_name, environment, installsSkills) => {
    expect(loadDaemonConfig(environment).installsSkills).toBe(installsSkills);
  });
});
