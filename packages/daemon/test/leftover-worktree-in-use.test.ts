import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTask } from "./fixtures/fleet.ts";
import { createStateWithRepository, openFleet, removeFolder, tasksRootOf, type ReopenableFleet } from "./fixtures/reopenable-fleet.ts";

const WAIT = { timeout: 15_000, interval: 20 };
const TEST_TIMEOUT_MS = 60_000;
const UNCOMMITTED_FILE = "UNCOMMITTED.md";

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-leftover-"));
});

afterEach(() => removeFolder(work));

async function openDeveloping(): Promise<ReopenableFleet> {
  const fleet = await openFleet(work, await createStateWithRepository(work));
  await createTask(fleet.orchestrator);
  await vi.waitFor(() => expect(fleet.started).toHaveLength(1), WAIT);
  fleet.sessionStarts(0);
  return fleet;
}

async function openWithQueuedFixRound(): Promise<ReopenableFleet> {
  const fleet = await openDeveloping();
  fleet.started[0]?.succeed();
  await vi.waitFor(() => expect(fleet.started).toHaveLength(2), WAIT);
  writeFileSync(join(tasksRootOf(work), fleet.task().id, "review.md"), "It does not work yet.\n\nVerdict: blocking\n");
  fleet.orchestrator.holdNewWork(true);
  fleet.started[1]?.succeed();
  await vi.waitFor(() => expect(fleet.runs("dev")).toHaveLength(2), WAIT);
  await vi.waitFor(() => expect(fleet.task()).toMatchObject({ stage: "developing", devRunIds: [fleet.run("dev", 1).id] }), WAIT);
  expect(fleet.run("dev", 1)).toMatchObject({ status: "queued", worktreeName: fleet.run("dev", 0).worktreeName });
  writeFileSync(join(fleet.worktreeOf(fleet.run("dev", 1)), UNCOMMITTED_FILE), "draft\n");
  return fleet;
}

async function startFixRound(fleet: ReopenableFleet): Promise<void> {
  fleet.orchestrator.holdNewWork(false);
  await vi.waitFor(() => expect(fleet.started).toHaveLength(3), WAIT);
  expect(fleet.run("dev", 1).status).toBe("running");
}

async function clearLeftovers(situation: string, { orchestrator, worktreeOf }: ReopenableFleet, live: Run) {
  const worktree = worktreeOf(live);
  expect(existsSync(join(worktree, UNCOMMITTED_FILE))).toBe(true);
  const { leftoverWorktreeCount } = await orchestrator.getStorageUsage();
  const { removed } = await orchestrator.clearStorage("leftover-worktrees");
  const outcome = { listed: leftoverWorktreeCount, removed, isWorktreeKept: existsSync(join(worktree, ".git")), isUncommittedFileKept: existsSync(join(worktree, UNCOMMITTED_FILE)) };
  console.log(`${situation} (${live.status} run in ${live.worktreeName}): ${JSON.stringify(outcome)}`);
  return outcome;
}

const NOTHING_CLEARED = { listed: 0, removed: 0, isWorktreeKept: true, isUncommittedFileKept: true };

describe("clearing leftover worktrees while a run works in the worktree of an earlier run", () => {
  it("keeps the worktree of a run that replaces one whose session was lost", async () => {
    const before = await openDeveloping();
    writeFileSync(join(before.worktreeOf(before.run("dev", 0)), UNCOMMITTED_FILE), "draft\n");
    await before.orchestrator.stopAgentsForShutdown();
    let starts = 0;
    const after = await openFleet(work, before.savedNow(), {
      startRun: () => ({ pid: undefined, finished: ++starts === 1 ? Promise.resolve({ outcome: "exited", exitCode: 1, stderrTail: "No conversation found" }) : new Promise(() => undefined), stop: async () => undefined }),
    });
    await vi.waitFor(() => expect(starts).toBe(2), WAIT);
    const [lost, replacement] = [after.run("dev", 0), after.run("dev", 1)];
    expect(replacement).toMatchObject({ status: "running", replacesRunId: lost.id, worktreeName: lost.worktreeName });

    expect(await clearLeftovers("Replacement after a lost session", after, replacement)).toEqual(NOTHING_CLEARED);
  }, TEST_TIMEOUT_MS);

  it("keeps the worktree a queued fix round is going to use", async () => {
    const fleet = await openWithQueuedFixRound();

    expect(await clearLeftovers("Fix round", fleet, fleet.run("dev", 1))).toEqual(NOTHING_CLEARED);
  }, TEST_TIMEOUT_MS);

  it("keeps the worktree a running fix round uses", async () => {
    const fleet = await openWithQueuedFixRound();
    await startFixRound(fleet);

    expect(await clearLeftovers("Fix round", fleet, fleet.run("dev", 1))).toEqual(NOTHING_CLEARED);
  }, TEST_TIMEOUT_MS);

  it("still removes a worktree no run uses, and keeps the one in use beside it", async () => {
    const fleet = await openWithQueuedFixRound();
    await startFixRound(fleet);
    fleet.started[2]?.succeed();
    await vi.waitFor(() => expect(fleet.started).toHaveLength(4), WAIT);
    await vi.waitFor(() => expect(fleet.task().reviewRunId).toBe(fleet.run("review", 1).id), WAIT);
    const unused = fleet.worktreeOf(fleet.run("review", 0));
    expect(existsSync(unused)).toBe(true);

    const outcome = await clearLeftovers("Second review, first review unused", fleet, fleet.run("dev", 1));
    console.log(`Unused worktree ${fleet.run("review", 0).worktreeName} still there: ${existsSync(unused)}`);

    expect(outcome).toEqual({ ...NOTHING_CLEARED, listed: 1, removed: 1 });
    expect(existsSync(unused)).toBe(false);
  }, TEST_TIMEOUT_MS);
});
