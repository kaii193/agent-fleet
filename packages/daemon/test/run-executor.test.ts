import { join } from "node:path";
import type { RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { startClaudeRun, type ClaudeRunHandle } from "../src/run-executor.ts";

const FAKE_CLAUDE = join(import.meta.dirname, "fixtures", "fake-claude.mjs");
const POLL_INTERVAL_MS = 50;
const WAIT_TIMEOUT_MS = 10_000;

function startFakeRun(prompt: string, extraArgs: readonly string[] = []): { handle: ClaudeRunHandle; events: RunEvent[] } {
  const events: RunEvent[] = [];
  const handle = startClaudeRun({
    executable: process.execPath,
    args: [FAKE_CLAUDE, ...extraArgs],
    cwd: import.meta.dirname,
    prompt,
    onEvent: (event) => events.push(event),
  });
  return { handle, events };
}

function assistantTexts(events: readonly RunEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "assistant-text" ? [event.text] : []));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

async function waitFor<T>(produce: () => T | undefined): Promise<T> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const value = produce();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error("Timed out waiting for condition");
}

describe("startClaudeRun", () => {
  it("delivers the prompt over stdin, including quotes, newlines and a leading dash", async () => {
    const prompt = '-looks like a flag\nline two with "quotes" & ampersand';
    const { handle, events } = startFakeRun(prompt);

    await handle.finished;

    expect(assistantTexts(events)).toContain(`prompt:${prompt}`);
  });

  it("passes the arguments unchanged", async () => {
    const { handle, events } = startFakeRun("hello", ["--settings", '{"a":{"b":true}}']);

    await handle.finished;

    expect(assistantTexts(events)).toContain('args:["--settings","{\\"a\\":{\\"b\\":true}}"]');
  });

  it("streams parsed events and reports a clean exit", async () => {
    const { handle, events } = startFakeRun("hello");

    const exit = await handle.finished;

    expect(events[0]).toMatchObject({ kind: "session-started", sessionId: "fake-session" });
    expect(events.at(-1)).toMatchObject({ kind: "result", subtype: "success", totalCostUsd: 0.01 });
    expect(exit).toEqual({ outcome: "exited", exitCode: 0, stderrTail: "" });
  });

  it("reports a non-zero exit code with the stderr tail", async () => {
    const { handle } = startFakeRun("EXIT_WITH_FAILURE");

    const exit = await handle.finished;

    expect(exit).toEqual({ outcome: "exited", exitCode: 3, stderrTail: "simulated failure" });
  });

  it("reports a spawn failure when the executable does not exist", async () => {
    const handle = startClaudeRun({
      executable: "agent-fleet-no-such-executable",
      args: [],
      cwd: import.meta.dirname,
      prompt: "x",
      onEvent: () => undefined,
    });

    const exit = await handle.finished;

    expect(exit.outcome).toBe("spawn-failed");
  });

  it("stop kills the agent and every process it started", async () => {
    const { handle, events } = startFakeRun("SPAWN_GRANDCHILD_AND_HANG");
    const grandchildPid = await waitFor(() => {
      const text = assistantTexts(events).find((entry) => entry.startsWith("grandchild:"));
      return text ? Number(text.slice("grandchild:".length)) : undefined;
    });
    const agentPid = handle.pid ?? Number.NaN;
    expect(isProcessAlive(agentPid)).toBe(true);
    expect(isProcessAlive(grandchildPid)).toBe(true);

    await handle.stop();
    await handle.finished;

    await waitFor(() => (isProcessAlive(grandchildPid) ? undefined : true));
    expect(isProcessAlive(agentPid)).toBe(false);
  });

  it("stop after exit is a no-op", async () => {
    const { handle } = startFakeRun("hello");
    await handle.finished;

    await expect(handle.stop()).resolves.toBeUndefined();
  });
});
