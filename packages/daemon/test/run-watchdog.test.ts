import { DEFAULT_WATCHDOG, type RunEvent } from "@agent-fleet/shared";
import { describe, expect, it, vi } from "vitest";
import { RunWatchdog } from "../src/run-watchdog.ts";
import { processStartedAt } from "../src/process-tree.ts";

const MINUTE = 60_000;
const PROBE_TIMEOUT_MS = 60_000;
// The probe gives up by itself on a busy computer and then answers null, so it is asked again.
const readStartOf = (pid: number) => vi.waitFor(async () => {
  const started = await processStartedAt(pid);
  if (!started) throw new Error(`The start time of process ${pid} could not be read`);
  return started;
}, { timeout: PROBE_TIMEOUT_MS - 10_000 });
let id = 0;
const call = (command: string): RunEvent => ({ kind: "tool-call", toolUseId: `u${++id}`, toolName: "Bash", inputSummary: JSON.stringify({ command }) });
const result = (isError: boolean, summary: string): RunEvent => ({ kind: "tool-result", toolUseId: `u${id}`, isError, summary });
const limits = { ...DEFAULT_WATCHDOG, wallMinutes: null };

function runCommand(watchdog: RunWatchdog, command: string, isError: boolean, summary: string) {
  watchdog.observe(call(command));
  return watchdog.observe(result(isError, summary));
}

describe("RunWatchdog", () => {
  it("ends a run that keeps failing the same call the same way", () => {
    const watchdog = new RunWatchdog(limits, 0);
    const trips = Array.from({ length: 5 }, () => runCommand(watchdog, "npm test", true, "Error: cannot find module './x'\nat line 3"));
    expect(trips.slice(0, 4).every((trip) => trip === null)).toBe(true);
    expect(trips[4]?.kind).toBe("repeating");
    expect(trips[4]?.detail).toContain("npm test");
  });

  it("does not count repeated successful calls, such as waiting for a server", () => {
    const watchdog = new RunWatchdog(limits, 0);
    const trips = Array.from({ length: 20 }, () => runCommand(watchdog, "curl localhost:3000/health", false, "ok"));
    expect(trips.every((trip) => trip === null)).toBe(true);
  });

  it("does not count different commands that each fail differently: that is the agent trying things", () => {
    const watchdog = new RunWatchdog(limits, 0);
    const trips = Array.from({ length: 10 }, (_, index) => runCommand(watchdog, `node try-${index}.mjs`, true, `Error: attempt ${index} failed in a new way`));
    expect(trips.every((trip) => trip === null)).toBe(true);
  });

  it("starts counting again after progress: the worktree changed or a failing call now passes", () => {
    const watchdog = new RunWatchdog(limits, 0);
    watchdog.observeWorktree("a");
    for (let index = 0; index < 4; index += 1) runCommand(watchdog, "npm test", true, "Error: 1 failed");
    watchdog.observeWorktree("b");
    for (let index = 0; index < 4; index += 1) expect(runCommand(watchdog, "npm test", true, "Error: 1 failed")).toBeNull();
    expect(runCommand(watchdog, "npm test", false, "all passed")).toBeNull();
    for (let index = 0; index < 4; index += 1) expect(runCommand(watchdog, "npm test", true, "Error: 1 failed")).toBeNull();
  });

  it("ends a run that works for its no-progress minutes without changing anything, not counting waits", () => {
    const watchdog = new RunWatchdog(limits, 0);
    watchdog.observeWorktree("a");
    expect(watchdog.tick(20 * MINUTE, false)).toBeNull();
    expect(watchdog.tick(80 * MINUTE, true)).toBeNull();
    expect(watchdog.tick(85 * MINUTE, false)).toBeNull();
    expect(watchdog.tick(91 * MINUTE, false)?.kind).toBe("no-progress");
  });

  it("does not count a foreground command still running as time without progress", () => {
    const watchdog = new RunWatchdog(limits, 0);
    watchdog.observeWorktree("a");
    watchdog.observe(call("pnpm build"));
    expect(watchdog.tick(40 * MINUTE, false)).toBeNull();
    watchdog.observe(result(false, "built"));
    expect(watchdog.tick(71 * MINUTE, false)?.kind).toBe("no-progress");
  });

  it("does not end a run that keeps changing the worktree before its run cap", () => {
    const watchdog = new RunWatchdog(limits, 0);
    for (let minute = 1; minute < 90; minute += 1) {
      watchdog.observeWorktree(`state-${minute}`);
      expect(watchdog.tick(minute * MINUTE, false)).toBeNull();
    }
    watchdog.observeWorktree("state-90");
    expect(watchdog.tick(90 * MINUTE, false)?.kind).toBe("run-cap");
  });

  it("ends a run when the task's hours run out, but waits for a background command first", () => {
    const watchdog = new RunWatchdog({ ...limits, wallMinutes: 30, noProgressMinutes: 0 }, 0);
    expect(watchdog.tick(31 * MINUTE, true)).toBeNull();
    expect(watchdog.tick(32 * MINUTE, false)?.kind).toBe("task-hours");
  });
});

describe("RunWatchdog: changes that do not make any check better", () => {
  it("ends a run that keeps changing code after a check failed, with no check getting better", () => {
    const watchdog = new RunWatchdog(limits, 0);
    watchdog.observe(call("pnpm test"), 0);
    watchdog.observe(result(true, "FAIL src/a.test.ts\nTests: 3 failed, 2 passed"), 0);
    for (let minute = 5; minute <= 40; minute += 5) {
      watchdog.observeWorktree(`v${minute}`, minute * MINUTE);
      expect(watchdog.tick(minute * MINUTE, false)).toBeNull();
    }
    watchdog.observeWorktree("v46", 46 * MINUTE);
    expect(watchdog.tick(46 * MINUTE, false)?.kind).toBe("no-result");
  });

  it("does not start that clock before any check failed: writing new code is not fixing", () => {
    const watchdog = new RunWatchdog(limits, 0);
    for (let minute = 5; minute <= 80; minute += 5) {
      watchdog.observeWorktree(`v${minute}`, minute * MINUTE);
      expect(watchdog.tick(minute * MINUTE, false)).toBeNull();
    }
  });

  it("counts fewer failing tests, and a build error turning into a test failure, as a better result", () => {
    const watchdog = new RunWatchdog({ ...limits, activeMinutes: 0 }, 0);
    watchdog.observe(call("pnpm test"), 0);
    watchdog.observe(result(true, "src/a.ts(3,1): error TS2304: Cannot find name 'x'"), 0);
    watchdog.observeWorktree("v1", 30 * MINUTE);
    watchdog.tick(30 * MINUTE, false);
    watchdog.observe(call("pnpm test"), 40 * MINUTE);
    watchdog.observe(result(true, "Tests: 4 failed, 1 passed"), 40 * MINUTE);
    watchdog.observeWorktree("v2", 70 * MINUTE);
    expect(watchdog.tick(70 * MINUTE, false)).toBeNull();
    watchdog.observe(call("pnpm test"), 80 * MINUTE);
    watchdog.observe(result(true, "Tests: 2 failed, 3 passed"), 80 * MINUTE);
    watchdog.observeWorktree("v3", 120 * MINUTE);
    expect(watchdog.tick(120 * MINUTE, false)).toBeNull();
    watchdog.observeWorktree("v4", 126 * MINUTE);
    expect(watchdog.tick(126 * MINUTE, false)?.kind).toBe("no-result");
  });

  it("ends a run whose code goes back to an earlier version twice with no better result", () => {
    const watchdog = new RunWatchdog(limits, 0);
    expect(watchdog.observeWorktree("A", MINUTE)).toBeNull();
    expect(watchdog.observeWorktree("B", 2 * MINUTE)).toBeNull();
    expect(watchdog.observeWorktree("A", 3 * MINUTE)).toBeNull();
    expect(watchdog.observeWorktree("B", 4 * MINUTE)?.kind).toBe("oscillating");
  });
});

describe("processStartedAt", () => {
  it("knows when this process started and that a number no process has is not running", async () => {
    const started = await readStartOf(process.pid);
    expect(Math.abs(started.getTime() - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000);
    expect(await processStartedAt(2 ** 22 - 7)).toBeNull();
  }, PROBE_TIMEOUT_MS);

  it.runIf(process.platform === "win32")("knows when a system process started that this user may not open", async () => {
    const SYSTEM_PID = 4;
    expect(() => process.kill(SYSTEM_PID, 0)).toThrow("EPERM");
    expect((await readStartOf(SYSTEM_PID)).getTime()).toBeLessThan(Date.now());
  }, PROBE_TIMEOUT_MS);
});
