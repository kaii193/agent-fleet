import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CorruptRunLogError, RunLog } from "../src/run-log.ts";
import { CorruptStateError, StateStore, type DaemonState } from "../src/state-store.ts";

const SAMPLE_STATE: DaemonState = {
  workspaces: [],
  tasks: [],
  agents: [],
  workflows: [],
  issueSources: [],
  teamFile: null,
  repositorySettings: [],
  projects: [{ id: "p1", name: "demo", repoPath: "C:/repos/demo" }],
  runs: [],
};

function createTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-fleet-test-"));
}

describe("StateStore", () => {
  it("loads an empty state when no file exists yet", async () => {
    const store = new StateStore(join(await createTempDir(), "state.json"));

    expect(await store.load()).toEqual({ workspaces: [], projects: [], runs: [], tasks: [], agents: [], workflows: [], issueSources: [], teamFile: null, repositorySettings: [] });
  });

  it("round-trips a saved state and leaves no temporary file behind", async () => {
    const directory = await createTempDir();
    const store = new StateStore(join(directory, "state.json"));

    await store.save(SAMPLE_STATE);

    expect(await new StateStore(join(directory, "state.json")).load()).toEqual(SAMPLE_STATE);
    expect(await readdir(directory)).toEqual(["state.json"]);
  });

  it("keeps the last of several concurrent saves", async () => {
    const filePath = join(await createTempDir(), "state.json");
    const store = new StateStore(filePath);
    const renamed: DaemonState = { ...SAMPLE_STATE, projects: [{ id: "p1", name: "renamed", repoPath: "C:/repos/demo" }] };

    await Promise.all([store.save(SAMPLE_STATE), store.save(renamed)]);

    expect(await store.load()).toEqual(renamed);
  });

  it("loads a state file written before workspaces existed", async () => {
    const filePath = join(await createTempDir(), "state.json");
    await writeFile(filePath, JSON.stringify({ projects: SAMPLE_STATE.projects, runs: [] }));

    expect(await new StateStore(filePath).load()).toEqual(SAMPLE_STATE);
  });

  it("refuses to load a file that is not JSON instead of silently resetting it", async () => {
    const filePath = join(await createTempDir(), "state.json");
    await writeFile(filePath, "{oops");

    await expect(new StateStore(filePath).load()).rejects.toThrow(CorruptStateError);
  });

  it("refuses to load JSON with the wrong shape", async () => {
    const filePath = join(await createTempDir(), "state.json");
    await writeFile(filePath, JSON.stringify({ projects: "nope", runs: [] }));

    await expect(new StateStore(filePath).load()).rejects.toThrow(CorruptStateError);
  });
});

describe("RunLog", () => {
  it("returns events in the order they were appended", async () => {
    const log = new RunLog(await createTempDir());
    await log.prepare();

    log.append("r1", { kind: "assistant-text", text: "one" });
    log.append("r1", { kind: "assistant-text", text: "two" });
    await log.close("r1");

    expect(await log.read("r1")).toEqual([
      { kind: "assistant-text", text: "one" },
      { kind: "assistant-text", text: "two" },
    ]);
  });

  it("returns no events for a run that never logged anything", async () => {
    const log = new RunLog(await createTempDir());

    expect(await log.read("missing")).toEqual([]);
  });

  it("ignores a final line that is still being written", async () => {
    const directory = await createTempDir();
    await writeFile(join(directory, "r1.jsonl"), '{"kind":"assistant-text","text":"done"}\n{"kind":"assis');

    expect(await new RunLog(directory).read("r1")).toEqual([{ kind: "assistant-text", text: "done" }]);
  });

  it("rejects a complete line with an unexpected shape", async () => {
    const directory = await createTempDir();
    await writeFile(join(directory, "r1.jsonl"), '{"kind":"mystery"}\n');

    await expect(new RunLog(directory).read("r1")).rejects.toThrow(CorruptRunLogError);
  });
});
