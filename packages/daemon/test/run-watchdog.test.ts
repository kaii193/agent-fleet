import { DEFAULT_WATCHDOG, type RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { RunWatchdog } from "../src/run-watchdog.ts";
import { processStartedAt } from "../src/process-tree.ts";

const MINUTE = 60_000;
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

describe("processStartedAt", () => {
  it("knows when this process started and that a number no process has is not running", async () => {
    const started = await processStartedAt(process.pid);
    expect(started).not.toBeNull();
    expect(Math.abs((started?.getTime() ?? 0) - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000);
    expect(await processStartedAt(2 ** 22 - 7)).toBeNull();
  });
});
