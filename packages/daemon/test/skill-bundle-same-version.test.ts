import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, EARLIER_RELEASE_HASHES, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

interface AppBuild {
  root: string;
  hashes: readonly string[];
}

const NAME = "af-one";
const APP_VERSION = "1.2.3";

let work: string;
let targetDir: string;
let olderApp: AppBuild;
let newerApp: AppBuild;

async function createApp(folder: string, content: string, earlierHashes: readonly string[]): Promise<AppBuild> {
  const root = join(work, folder);
  const skill = join(root, "skills", NAME);
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: APP_VERSION }));
  writeFileSync(join(skill, "SKILL.md"), content);
  return { root, hashes: [...earlierHashes, await hashSkill(skill)] };
}

async function start(app: AppBuild) {
  const { skills } = await syncSkills({ sourceDir: join(app.root, "skills"), targetDir, installMissing: [NAME], releaseHashes: { [NAME]: app.hashes } });
  return skills[0];
}

const versionOf = (app: AppBuild): unknown => (JSON.parse(readFileSync(join(app.root, "package.json"), "utf8")) as { version: unknown }).version;
const readInstalled = (file: string) => readFileSync(join(targetDir, NAME, file), "utf8");

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-same-version-"));
  targetDir = join(work, "home", "skills");
  olderApp = await createApp("older", "older content\n", []);
  newerApp = await createApp("newer", "newer content\n", olderApp.hashes);
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("two bundles of the same package version with different skills", () => {
  it("keep the newer copy when the older bundle runs last", async () => {
    expect(versionOf(olderApp)).toBe(versionOf(newerApp));
    await start(newerApp);
    const markerBefore = readInstalled(SKILL_MARKER_FILE);

    expect(await start(olderApp)).toEqual({ name: NAME, state: "current", hasNewVersion: false, detail: null });

    expect(readInstalled("SKILL.md")).toBe("newer content\n");
    expect(readInstalled(SKILL_MARKER_FILE)).toBe(markerBefore);
  });

  it("update the older copy when the newer bundle runs last", async () => {
    expect(versionOf(olderApp)).toBe(versionOf(newerApp));
    await start(olderApp);

    expect(await start(newerApp)).toMatchObject({ state: "updated" });

    expect(readInstalled("SKILL.md")).toBe("newer content\n");
  });
});

describe("EARLIER_RELEASE_HASHES", () => {
  it.each(readdirSync(BUNDLED_SKILLS_DIR).filter((name) => name.startsWith("af-")))("ends with the current version of %s", async (name) => {
    const currentHash = await hashSkill(join(BUNDLED_SKILLS_DIR, name));
    expect(EARLIER_RELEASE_HASHES[name]?.at(-1), `${name} changed: append "${currentHash}" to the end of its list in EARLIER_RELEASE_HASHES and keep the earlier lines`).toBe(currentHash);
  });
});
