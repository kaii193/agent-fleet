import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive } from "../src/process-tree.ts";
import { endRunProcesses, readScanReport, RUN_ID_ENV } from "../src/run-processes.ts";

const SCAN_TIMEOUT_MS = 60_000;
const STAY_ALIVE = `setTimeout(() => undefined, ${SCAN_TIMEOUT_MS})`;
const LEAVE_A_CHILD_BEHIND = `const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(STAY_ALIVE)}], { detached: true, stdio: ["ignore", "inherit", "ignore"], windowsHide: true }); child.unref(); console.log(child.pid);`;

const started: ChildProcess[] = [];

function startMarked(code: string, runId: string): ChildProcess {
  const child = spawn(process.execPath, ["-e", code], { env: { ...process.env, [RUN_ID_ENV]: runId }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  started.push(child);
  return child;
}

// The orphan holds the parent's output open, so that output closes only when the orphan has ended.
async function leaveOrphanOf(runId: string): Promise<{ pid: number; ended: Promise<unknown> }> {
  const parent = startMarked(LEAVE_A_CHILD_BEHIND, runId);
  if (!parent.stdout) throw new Error("The parent has no output to read");
  const ended = once(parent.stdout, "close");
  const exited = once(parent, "exit");
  const [output] = await once(parent.stdout, "data");
  await exited;
  return { pid: Number(output), ended };
}

// Ends them by handle: Windows soon gives the number of an ended process to another one, such as a git of a test beside this one.
afterEach(() => {
  for (const child of started.splice(0)) child.kill();
});

describe("endRunProcesses", () => {
  it.runIf(process.platform === "win32" || process.platform === "linux")(
    "ends an agent and a detached child whose parent is gone, and leaves every other process",
    async () => {
      // The scan covers the whole machine, so a fixed id would let two test runs end each other's processes.
      const runId = `run-${randomUUID()}`;
      const agent = startMarked(STAY_ALIVE, runId);
      const other = startMarked(STAY_ALIVE, `${runId}-hundred`);
      const orphan = await leaveOrphanOf(runId);

      const scan = await endRunProcesses([runId]);

      expect(scan.isConfirmed).toBe(true);
      expect(scan.ended.map(({ pid }) => pid)).toEqual(expect.arrayContaining([agent.pid, orphan.pid]));
      await orphan.ended;
      expect(isProcessAlive(other.pid ?? 0)).toBe(true);
    },
    SCAN_TIMEOUT_MS,
  );

  it("has nothing to do without runs", async () => {
    expect(await endRunProcesses([])).toEqual({ isConfirmed: true, ended: [], remaining: [] });
  });
});

describe("readScanReport", () => {
  it("does not trust a scan that did not finish", () => {
    expect(readScanReport("ended 12 run-one\r\n").isConfirmed).toBe(false);
  });

  it("reports a process that could not be ended", () => {
    expect(readScanReport("ended 12 run-one\r\nremaining 13 run-two\r\nscan-complete\r\n")).toEqual({ isConfirmed: false, ended: [{ pid: 12, runId: "run-one" }], remaining: [{ pid: 13, runId: "run-two" }] });
  });
});
