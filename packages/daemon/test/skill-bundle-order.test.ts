import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, EARLIER_RELEASE_HASHES, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

type ReleaseHashes = Readonly<Record<string, readonly string[]>>;

const NAME = "af-one";
const OLDER_SKILLS_DIR = join(import.meta.dirname, "fixtures", "older-skills");
const KEPT = { name: NAME, state: "current", hasNewVersion: false, detail: null };

let work: string;
let targetDir: string;
let v1: string;
let v2: string;
let v3: string;

const bundleOf = (version: string) => join(work, `bundle-${version}`);
const readContent = () => readFileSync(join(targetDir, NAME, "SKILL.md"), "utf8");
const readMarkerText = () => readFileSync(join(targetDir, NAME, SKILL_MARKER_FILE), "utf8");
const readMarker = (): unknown => JSON.parse(readMarkerText());

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

async function createBundle(version: string): Promise<string> {
  write(bundleOf(version), { [`${NAME}/SKILL.md`]: `one ${version}\n` });
  return hashSkill(join(bundleOf(version), NAME));
}

async function syncFrom(version: string, hashes: readonly string[], isDryRun = false) {
  const { skills } = await syncSkills({ sourceDir: bundleOf(version), targetDir, installMissing: [NAME], isDryRun, releaseHashes: { [NAME]: hashes } });
  return skills[0];
}

function putCopy(content: string, marker?: unknown): void {
  write(join(targetDir, NAME), { "SKILL.md": content });
  if (marker !== undefined) write(join(targetDir, NAME), { [SKILL_MARKER_FILE]: JSON.stringify(marker) });
}

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-skill-order-"));
  targetDir = join(work, "home", "skills");
  v1 = await createBundle("v1");
  v2 = await createBundle("v2");
  v3 = await createBundle("v3");
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("an unedited copy", () => {
  it.each([false, true])("from a newer bundle is kept when an older bundle syncs (dry run: %s)", async (isDryRun) => {
    await syncFrom("v2", [v1, v2]);
    const markerBefore = readMarkerText();

    expect(await syncFrom("v1", [v1], isDryRun)).toEqual(KEPT);

    expect(readContent()).toBe("one v2\n");
    expect(readMarkerText()).toBe(markerBefore);
  });

  it("from an older bundle is updated when a newer bundle syncs", async () => {
    await syncFrom("v1", [v1]);

    expect(await syncFrom("v2", [v1, v2])).toMatchObject({ state: "updated" });

    expect(readContent()).toBe("one v2\n");
    expect(readMarker()).toEqual({ hash: v2, revision: 2 });
  });

  it("of a version whose content went back to an earlier one keeps its later place", async () => {
    expect(await syncFrom("v1", [v1, v2, v1])).toMatchObject({ state: "installed" });
    expect(readMarker()).toEqual({ hash: v1, revision: 3 });

    expect(await syncFrom("v2", [v1, v2])).toEqual(KEPT);

    expect(readContent()).toBe("one v1\n");
  });

  it.each(["af-setup", "af-fleet-task"])("of today's %s is kept when the bundle of an older release syncs", async (name) => {
    const olderHash = await hashSkill(join(OLDER_SKILLS_DIR, name));
    const hashes = EARLIER_RELEASE_HASHES[name] ?? [];
    const olderHashes: ReleaseHashes = { [name]: hashes.slice(0, hashes.lastIndexOf(olderHash) + 1) };
    const olderBundle = join(work, "older-release");
    cpSync(join(OLDER_SKILLS_DIR, name), join(olderBundle, name), { recursive: true });
    await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: [name] });
    const markerBefore = readFileSync(join(targetDir, name, SKILL_MARKER_FILE), "utf8");

    const { skills } = await syncSkills({ sourceDir: olderBundle, targetDir, installMissing: [name], releaseHashes: olderHashes });

    expect(skills).toEqual([{ ...KEPT, name }]);
    expect(await hashSkill(join(targetDir, name))).toBe(await hashSkill(join(BUNDLED_SKILLS_DIR, name)));
    expect(readFileSync(join(targetDir, name, SKILL_MARKER_FILE), "utf8")).toBe(markerBefore);
  });
});

describe("a marker that holds only a hash", () => {
  it("is read without error, and the copy is updated when its hash is not listed", async () => {
    putCopy("one v1\n", { hash: v1 });

    expect(await syncFrom("v2", [v2])).toEqual({ name: NAME, state: "updated", hasNewVersion: false, detail: null });

    expect(readContent()).toBe("one v2\n");
  });

  it("takes its place from the list, so a copy listed after the bundle is kept", async () => {
    putCopy("one v2\n", { hash: v2 });

    expect(await syncFrom("v1", [v1, v2])).toEqual(KEPT);

    expect(readContent()).toBe("one v2\n");
    expect(readMarker()).toEqual({ hash: v2 });
  });

  it("gains its revision when the copy equals the bundle", async () => {
    putCopy("one v2\n", { hash: v2 });

    expect(await syncFrom("v2", [v1, v2])).toEqual(KEPT);

    expect(readMarker()).toEqual({ hash: v2, revision: 2 });
  });

  it.each(["7", -1, 0, 1.5, null])("is what a marker with the revision %j counts as", async (revision) => {
    putCopy("one v1\n", { hash: v1, revision });

    expect(await syncFrom("v2", [v1, v2])).toMatchObject({ state: "updated" });

    expect(readMarker()).toEqual({ hash: v2, revision: 2 });
  });
});

describe("a marker of the bundle's own content", () => {
  it("never goes back to a lower revision", async () => {
    putCopy("one v1\n", { hash: v1, revision: 3 });

    expect(await syncFrom("v1", [v1])).toEqual(KEPT);

    expect(readMarker()).toEqual({ hash: v1, revision: 3 });
  });
});

describe("a copy that is not provably unedited", () => {
  it("is kept when it was edited, and a newer bundle is announced", async () => {
    await syncFrom("v1", [v1]);
    putCopy("mine\n");
    const markerBefore = readMarkerText();

    expect(await syncFrom("v2", [v1, v2])).toEqual({ name: NAME, state: "edited", hasNewVersion: true, detail: null });

    expect(readContent()).toBe("mine\n");
    expect(readMarkerText()).toBe(markerBefore);
  });

  it("is kept when it was edited, and an older bundle is not announced as a new version", async () => {
    await syncFrom("v3", [v1, v2, v3]);
    putCopy("mine\n");
    const markerBefore = readMarkerText();

    expect(await syncFrom("v2", [v1, v2])).toEqual({ name: NAME, state: "edited", hasNewVersion: false, detail: null });

    expect(readContent()).toBe("mine\n");
    expect(readMarkerText()).toBe(markerBefore);
  });

  it("is kept when its origin is unknown", async () => {
    putCopy("someone else's\n");

    expect(await syncFrom("v2", [v1, v2])).toEqual({ name: NAME, state: "edited", hasNewVersion: true, detail: null, isOriginUnknown: true });

    expect(readContent()).toBe("someone else's\n");
  });
});
