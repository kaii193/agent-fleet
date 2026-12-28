import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive } from "../src/process-tree.ts";
import { endRunProcesses, readScanReport, RUN_ID_ENV } from "../src/run-processes.ts";

const STAY_ALIVE = "setInterval(() => undefined, 1000)";
const LEAVE_A_CHILD_BEHIND = `const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(STAY_ALIVE)}], { detached: true, stdio: "ignore", windowsHide: true }); child.unref(); console.log(child.pid);`;
const SCAN_TIMEOUT_MS = 60_000;

const startedPids: number[] = [];

function startMarked(code: string, runId: string): ChildProcess {
  const child = spawn(process.execPath, ["-e", code], { env: { ...process.env, [RUN_ID_ENV]: runId }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  if (child.pid) startedPids.push(child.pid);
  return child;
}

async function leaveOrphanOf(runId: string): Promise<number> {
  const parent = startMarked(LEAVE_A_CHILD_BEHIND, runId);
  const [output] = parent.stdout ? await once(parent.stdout, "data") : [""];
  parent.stdout?.destroy();
  const orphanPid = Number(output);
  startedPids.push(orphanPid);
  if (parent.exitCode === null) await once(parent, "exit");
  return orphanPid;
}

afterEach(() => {
  for (const pid of startedPids.splice(0)) if (isProcessAlive(pid)) process.kill(pid);
});

describe("endRunProcesses", () => {
  it.runIf(process.platform === "win32" || process.platform === "linux")(
    "ends an agent and a detached child whose parent is gone, and leaves every other process",
    async () => {
      // The scan covers the whole machine, so a fixed id would let two test runs end each other's processes.
      const runId = `run-${randomUUID()}`;
      const agent = startMarked(STAY_ALIVE, runId);
      const other = startMarked(STAY_ALIVE, `${runId}-hundred`);
      const orphanPid = await leaveOrphanOf(runId);

      const scan = await endRunProcesses([runId]);

      expect(scan.isConfirmed).toBe(true);
      expect(scan.ended.map(({ pid }) => pid)).toEqual(expect.arrayContaining([agent.pid, orphanPid]));
      expect(isProcessAlive(orphanPid)).toBe(false);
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
