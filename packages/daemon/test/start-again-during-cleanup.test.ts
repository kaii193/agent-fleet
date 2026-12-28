import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonState } from "../src/state-store.ts";
import { createTask, settle, type FleetOverrides } from "./fixtures/fleet.ts";
import { createStateWithRepository, openFleet, removeFolder, type ReopenableFleet } from "./fixtures/reopenable-fleet.ts";

const WAIT = { timeout: 15_000, interval: 20 };
const TEST_TIMEOUT_MS = 60_000;

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-start-cleanup-"));
});

afterEach(() => removeFolder(work));

async function openStoppedWhileDeveloping(overrides: FleetOverrides = {}): Promise<ReopenableFleet> {
  const fleet = await openFleet(work, await createStateWithRepository(work), overrides);
  await createTask(fleet.orchestrator);
  await vi.waitFor(() => expect(fleet.started).toHaveLength(1), WAIT);
  fleet.sessionStarts(0);
  await fleet.orchestrator.stopTasks([fleet.task().id]);
  await vi.waitFor(() => expect(fleet.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true }), WAIT);
  expect(fleet.run("dev", 0).status).toBe("stopped");
  return fleet;
}

async function closeDuringCleanup(): Promise<{ closed: DaemonState; oldWorktree: string }> {
  const removing: string[] = [];
  const before = await openStoppedWhileDeveloping({
    deleteWorktree: ({ worktreePath }) => {
      removing.push(worktreePath);
      return new Promise(() => undefined);
    },
  });
  const oldWorktree = before.worktreeOf(before.run("dev", 0));
  await before.orchestrator.startTasks([before.task().id]);
  await vi.waitFor(() => expect(removing).toEqual([oldWorktree]), WAIT);
  await before.orchestrator.stopAgentsForShutdown();
  const closed = before.savedNow();
  expect(closed.tasks[0]).toMatchObject({ stage: "developing", isStoppedByPerson: false });
  expect(before.started).toHaveLength(1);
  return { closed, oldWorktree };
}

const printOutcome = (situation: string, { task, started }: ReopenableFleet) =>
  console.log(`${situation}: stage=${task().stage}, isStoppedByPerson=${task().isStoppedByPerson}, agents started=${started.length}`);

describe("opening Agent Fleet again after a person stopped a task while its developer worked", () => {
  it("goes on with the task when it was started again and the app closed while the old worktree was removed", async () => {
    const { closed } = await closeDuringCleanup();

    const after = await openFleet(work, closed);
    await vi.waitFor(() => expect(after.started.length > 0 || after.task().isStoppedByPerson).toBe(true), WAIT);
    await settle();
    printOutcome("Stopped, started again, closed during the cleanup, opened again", after);

    expect(after.started).toHaveLength(1);
    expect(after.runs("dev").filter((run) => run.status === "running")).toHaveLength(1);
    expect(after.task()).toMatchObject({ stage: "developing", isStoppedByPerson: false });
  }, TEST_TIMEOUT_MS);

  it("counts the old worktree as a leftover and clears it, and keeps the one of the new developer", async () => {
    const { closed, oldWorktree } = await closeDuringCleanup();

    const after = await openFleet(work, closed);
    await vi.waitFor(() => expect(after.started).toHaveLength(1), WAIT);
    const newWorktree = after.worktreeOf(after.run("dev", 1));
    expect(newWorktree).not.toBe(oldWorktree);
    expect([existsSync(oldWorktree), existsSync(newWorktree)]).toEqual([true, true]);
    const { leftoverWorktreeCount } = await after.orchestrator.getStorageUsage();
    const { removed } = await after.orchestrator.clearStorage("leftover-worktrees");
    const outcome = { listed: leftoverWorktreeCount, removed, isOldWorktreeKept: existsSync(oldWorktree), isNewWorktreeKept: existsSync(join(newWorktree, ".git")) };
    console.log(`Leftover worktrees after opening again: ${JSON.stringify(outcome)}`);

    expect(outcome).toEqual({ listed: 1, removed: 1, isOldWorktreeKept: false, isNewWorktreeKept: true });
  }, TEST_TIMEOUT_MS);

  it("keeps the task stopped when nobody started it again", async () => {
    const before = await openStoppedWhileDeveloping();
    await before.orchestrator.stopAgentsForShutdown();

    const after = await openFleet(work, before.savedNow());
    await settle();
    printOutcome("Stopped, closed, opened again", after);

    expect(after.started).toHaveLength(0);
    expect(after.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true });
  }, TEST_TIMEOUT_MS);
});
