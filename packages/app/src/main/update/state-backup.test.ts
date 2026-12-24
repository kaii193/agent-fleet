import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backUpState } from "./state-backup";

const NOW = new Date("2026-12-24T10:11:12.345Z");
const NEW_BACKUP = "state.json.before-update-1.0.0-to-1.0.1-20261224101112345.bak";

let directory = "";
let statePath = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "agent-fleet-backup-"));
  statePath = join(directory, "state.json");
});

afterEach(() => rm(directory, { recursive: true, force: true }));

const backUp = () => backUpState({ statePath, from: "1.0.0", to: "1.0.1", now: NOW, reportError: () => undefined });

describe("backUpState", () => {
  it("writes an identical copy, keeps the 5 newest update backups and leaves other files alone", async () => {
    const olderBackups = [1, 2, 3, 4, 5, 6].map((day) => `state.json.before-update-0.9.${10 - day}-to-1.0.0-2026120${day}000000000.bak`);
    const otherFiles = ["state.json.before-not-needed-abc.bak", "state.json.before-update-mine.bak", "state.json.bak"];
    for (const name of [...olderBackups, ...otherFiles]) await writeFile(join(directory, name), name);
    await writeFile(statePath, '{"tasks":["tiếng Việt"]}');

    expect(await backUp()).toBe(join(directory, NEW_BACKUP));

    expect(await readFile(join(directory, NEW_BACKUP))).toEqual(await readFile(statePath));
    expect((await readdir(directory)).sort()).toEqual(["state.json", NEW_BACKUP, ...olderBackups.slice(2), ...otherFiles].sort());
  });

  it("never overwrites a backup", async () => {
    await writeFile(statePath, "new");
    await writeFile(join(directory, NEW_BACKUP), "old");
    await expect(backUp()).rejects.toThrow("could not be backed up");
    expect(await readFile(join(directory, NEW_BACKUP), "utf8")).toBe("old");
  });

  it("has nothing to back up when there is no state yet", async () => {
    expect(await backUp()).toBeNull();
    expect(await readdir(directory)).toEqual([]);
  });

  it("stops the update when the state cannot be read", async () => {
    await mkdir(statePath);
    await expect(backUp()).rejects.toThrow("could not be backed up");
  });
});
