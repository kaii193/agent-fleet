import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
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
  setupConfirmations: [],
  projects: [{ id: "p1", name: "demo", repoPath: "C:/repos/demo" }],
  runs: [],
};

const OBSOLETE_REASON = "Không cần làm nữa: pull request https://example.invalid/pull/7 đã merge, nên không còn gì để sửa trên nó.";
const FIXED_PULL_REQUEST = { url: "https://example.invalid/pull/7", branch: "feat/seven", mergeBase: null };

function savedTask(id: string, overrides: Record<string, unknown>) {
  return { id, homeProjectId: "p1", title: id, description: "", stage: "rejected", planRunIds: [], planPath: null, repoOrder: [], devRunIds: [], devStepIndex: 0, reviewRunId: null, reviewPath: null, revisionNote: null, failureReason: null, createdAt: "2026-12-20T08:00:00.000Z", updatedAt: "2026-12-21T08:00:00.000Z", ...overrides };
}

async function writeState(tasks: readonly unknown[]): Promise<{ directory: string; filePath: string; text: string }> {
  const directory = await createTempDir();
  const filePath = join(directory, "state.json");
  const text = JSON.stringify({ projects: SAMPLE_STATE.projects, runs: [], tasks }, null, 2);
  await writeFile(filePath, text);
  return { directory, filePath, text };
}

function createTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-fleet-test-"));
}

describe("StateStore", () => {
  it("loads an empty state when no file exists yet", async () => {
    const store = new StateStore(join(await createTempDir(), "state.json"));

    expect(await store.load()).toEqual({ workspaces: [], projects: [], runs: [], tasks: [], agents: [], workflows: [], issueSources: [], teamFile: null, repositorySettings: [], setupConfirmations: [] });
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

  it("loads a task written before tasks could build on an open pull request, without waiting for a merge", async () => {
    const { filePath } = await writeState([savedTask("old", { stage: "backlog", dependsOn: ["earlier"], fixesPullRequest: FIXED_PULL_REQUEST })]);

    const [task] = (await new StateStore(filePath).load()).tasks;

    expect(task).toMatchObject({ dependsOn: ["earlier"], waitForMerge: false, stack: null, dependencyWait: null, fixesPullRequest: FIXED_PULL_REQUEST });
  });

  it("loads an open landing written before Agent Fleet read pull request descriptions, and keeps saved confirmations", async () => {
    const landing = { projectId: "p1", branch: "feat/seven", prUrl: "https://example.invalid/pull/7", autoMerge: false, state: "open", note: null };
    const { filePath } = await writeState([savedTask("old", { stage: "done", landings: [landing] })]);
    const store = new StateStore(filePath);
    const confirmation = { url: landing.prUrl, projectId: "p1", items: ["[before-merge] Thêm khoá"], confirmedBy: "app-user", confirmedAt: "2026-12-24T08:00:00.000Z" };

    const loaded = await store.load();
    await store.save({ ...loaded, setupConfirmations: [confirmation] });

    expect(loaded.tasks[0]?.landings[0]).toMatchObject(landing);
    expect((await store.load()).setupConfirmations).toEqual([confirmation]);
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

describe("StateStore, tasks Agent Fleet closed before the stage not-needed existed", () => {
  it("converts only them, after copying the original file, and converts nothing the second time", async () => {
    const { directory, filePath, text } = await writeState([
      savedTask("merged", { fixesPullRequest: FIXED_PULL_REQUEST, failureReason: OBSOLETE_REASON }),
      savedTask("closed", { fixesPullRequest: FIXED_PULL_REQUEST, failureReason: OBSOLETE_REASON.replace("đã merge", "đã đóng") }),
      savedTask("by-person", { fixesPullRequest: FIXED_PULL_REQUEST }),
      savedTask("other-reason", { fixesPullRequest: FIXED_PULL_REQUEST, failureReason: "Someone wrote: Không cần làm nữa: pull request" }),
      savedTask("no-pull-request", { failureReason: OBSOLETE_REASON }),
      savedTask("stopped", { stage: "failed", fixesPullRequest: FIXED_PULL_REQUEST, failureReason: OBSOLETE_REASON }),
    ]);
    const store = new StateStore(filePath);

    const converted = await store.load();

    const closureOf = (kind: string) => ({ kind, closedBy: "agent-fleet", reference: { kind: "pull-request", url: FIXED_PULL_REQUEST.url }, at: "2026-12-21T08:00:00.000Z" });
    expect(converted.tasks.map((task) => [task.id, task.stage, task.closure])).toEqual([
      ["merged", "not-needed", closureOf("pull-request-merged")],
      ["closed", "not-needed", closureOf("pull-request-closed")],
      ["by-person", "rejected", null],
      ["other-reason", "rejected", null],
      ["no-pull-request", "rejected", null],
      ["stopped", "failed", null],
    ]);
    expect(converted.tasks[0]).toMatchObject({ failureReason: OBSOLETE_REASON, updatedAt: "2026-12-21T08:00:00.000Z" });
    const [backup, ...others] = (await readdir(directory)).filter((name) => name.endsWith(".bak"));
    expect(others).toEqual([]);
    expect(await readFile(join(directory, backup ?? ""), "utf8")).toBe(text);

    await store.save(converted);

    expect(await store.load()).toEqual(converted);
    expect((await readdir(directory)).filter((name) => name.endsWith(".bak"))).toEqual([backup]);
  });

  it("writes no backup when there is nothing to convert", async () => {
    const { directory, filePath } = await writeState([savedTask("by-person", {})]);

    await new StateStore(filePath).load();

    expect(await readdir(directory)).toEqual(["state.json"]);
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
