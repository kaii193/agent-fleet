import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_SKILLS_DIR, DEFAULT_SKILL_NAMES, hashSkill, SKILL_MARKER_FILE, syncSkills } from "../src/skill-installer.ts";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const readSource = (path: string) => readFileSync(join(ROOT, path), "utf8");

let targetDir: string;

beforeEach(() => {
  targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-skill-marker-"));
});

afterEach(() => rmSync(targetDir, { recursive: true, force: true }));

describe("the skill marker", () => {
  it("is left to syncSkills by install.mjs", () => {
    const source = readSource("scripts/install.mjs");
    expect(source).toMatch(/const \{ syncSkills \} = await import\("\.\.\/packages\/daemon\/src\/skill-installer\.ts"\)/);
    expect(source).toMatch(/await syncSkills\(\{/);
    expect(source).not.toContain(SKILL_MARKER_FILE);
    expect(source).not.toMatch(/SKILL_MARKER_FILE|writeMarker/);
  });

  it("is left to syncSkills by the daemon", () => {
    const source = readSource("packages/daemon/src/main.ts");
    expect(source).toMatch(/import \{[^}]*\bsyncSkills\b[^}]*\} from "\.\/skill-installer\.ts"/);
    expect(source).toMatch(/await syncSkills\(\{/);
    expect(source).not.toContain(SKILL_MARKER_FILE);
    expect(source).not.toMatch(/SKILL_MARKER_FILE|writeMarker/);
  });

  it("is written in one place only", () => {
    const source = readSource("packages/daemon/src/skill-installer.ts");
    expect(source.match(/\bwriteFile\(/g)).toHaveLength(1);
    expect(source).toMatch(/function writeMarker\([^)]*\): Promise<void> \{\s*return writeFile\(/);
  });

  it("holds the hash and a revision that can be ordered", async () => {
    await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir, installMissing: DEFAULT_SKILL_NAMES });

    for (const name of DEFAULT_SKILL_NAMES) {
      const marker = JSON.parse(readFileSync(join(targetDir, name, SKILL_MARKER_FILE), "utf8")) as Record<string, unknown>;
      expect(Object.keys(marker)).toEqual(["hash", "revision"]);
      expect(marker.hash).toBe(await hashSkill(join(BUNDLED_SKILLS_DIR, name)));
      expect(Number.isSafeInteger(marker.revision) && Number(marker.revision) > 0).toBe(true);
    }
  });
});
