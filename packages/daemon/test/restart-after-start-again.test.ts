import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTask, settle } from "./fixtures/fleet.ts";
import { createStateWithRepository, openFleet, removeFolder, type ReopenableFleet } from "./fixtures/reopenable-fleet.ts";

const WAIT = { timeout: 15_000, interval: 20 };
const TEST_TIMEOUT_MS = 60_000;
const GATE_SCRIPT = `import { appendFileSync, existsSync } from "node:fs";
const [log, hold] = process.argv.slice(2);
appendFileSync(log, "gate\\n");
while (existsSync(hold)) await new Promise((done) => setTimeout(done, 50));
`;

let work = "";
let gateLog = "";
let gateHold = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-start-again-"));
  gateLog = join(work, "gate.log");
  gateHold = join(work, "gate.hold");
});

afterEach(async () => {
  rmSync(gateHold, { force: true });
  await removeFolder(work);
});

const gateRuns = () => (existsSync(gateLog) ? readFileSync(gateLog, "utf8").trim().split("\n").length : 0);

const quoted = (path: string) => `"${path.replaceAll("\\", "/")}"`;

async function openStoppedInReview(): Promise<ReopenableFleet> {
  const script = join(work, "gate.mjs");
  writeFileSync(script, GATE_SCRIPT);
  const fleet = await openFleet(work, await createStateWithRepository(work, [`node ${[script, gateLog, gateHold].map(quoted).join(" ")}`]));
  await createTask(fleet.orchestrator);
  await vi.waitFor(() => expect(fleet.started).toHaveLength(1), WAIT);
  fleet.started[0]?.succeed();
  await vi.waitFor(() => expect(fleet.started).toHaveLength(2), WAIT);
  fleet.sessionStarts(1);
  await fleet.orchestrator.stopTasks([fleet.task().id]);
  await vi.waitFor(() => expect(fleet.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true }), WAIT);
  expect(fleet.run("review", 0).status).toBe("stopped");
  return fleet;
}

const printOutcome = (situation: string, { task, started }: ReopenableFleet) =>
  console.log(`${situation}: stage=${task().stage}, isStoppedByPerson=${task().isStoppedByPerson}, agents started=${started.length}`);

describe("opening Agent Fleet again after a person stopped a task during its review", () => {
  it("goes on with the review when the task was started again and the app closed while the gates ran", async () => {
    const before = await openStoppedInReview();
    writeFileSync(gateHold, "");
    const gateRunsBefore = gateRuns();
    await before.orchestrator.startTasks([before.task().id]);
    await vi.waitFor(() => expect(gateRuns()).toBe(gateRunsBefore + 1), WAIT);
    await before.orchestrator.stopAgentsForShutdown();
    const closed = before.savedNow();
    expect(closed.tasks[0]).toMatchObject({ stage: "reviewing", isStoppedByPerson: false });
    expect(closed.runs.filter((run) => run.status === "queued" || run.status === "running")).toEqual([]);
    rmSync(gateHold);
    await vi.waitFor(() => expect(before.runs("review")).toHaveLength(2), WAIT);

    const after = await openFleet(work, closed);
    await vi.waitFor(() => expect(after.started.length > 0 || after.task().isStoppedByPerson).toBe(true), WAIT);
    await settle();
    printOutcome("Stopped, started again, closed during the gates, opened again", after);

    expect(after.started).toHaveLength(1);
    expect(after.runs("review").filter((run) => run.status === "running")).toHaveLength(1);
    expect(after.task()).toMatchObject({ stage: "reviewing", isStoppedByPerson: false });
  }, TEST_TIMEOUT_MS);

  it("keeps the task stopped when nobody started it again", async () => {
    const before = await openStoppedInReview();
    await before.orchestrator.stopAgentsForShutdown();

    const after = await openFleet(work, before.savedNow());
    await settle();
    printOutcome("Stopped, closed, opened again", after);

    expect(after.started).toHaveLength(0);
    expect(after.task()).toMatchObject({ stage: "failed", isStoppedByPerson: true });
  }, TEST_TIMEOUT_MS);
});
