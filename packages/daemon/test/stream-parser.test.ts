import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { parseStreamLine } from "../src/stream-parser.ts";

const SPIKE_FIXTURE = join(import.meta.dirname, "fixtures", "spike-run.jsonl");

function parseFixture(): RunEvent[] {
  return readFileSync(SPIKE_FIXTURE, "utf8").split("\n").flatMap(parseStreamLine);
}

describe("parseStreamLine on a recorded Claude Code 2.1.332 run", () => {
  const events = parseFixture();

  it("starts with the session id and worktree cwd", () => {
    expect(events[0]).toEqual({
      kind: "session-started",
      sessionId: "a3afd3a2-7708-48a8-a749-501e98d49359",
      cwd: "C:\\fixture\\repo\\.claude\\worktrees\\spike",
      model: "claude-opus-5-5",
    });
  });

  it("reports every tool call in order", () => {
    const toolNames = events.flatMap((event) => (event.kind === "tool-call" ? [event.toolName] : []));
    expect(toolNames).toEqual(["Read", "Edit", "Write", "Bash"]);
  });

  it("reports the blocked outside write with its reason", () => {
    expect(events).toContainEqual({
      kind: "permission-denied",
      toolName: "Write",
      reason: expect.stringContaining("blockWritesOutsideWorkingDirectories"),
    });
  });

  it("reports the Bash call denied by dontAsk mode", () => {
    expect(events).toContainEqual({ kind: "permission-denied", toolName: "Bash", reason: expect.any(String) });
  });

  it("marks the denied tool results as errors", () => {
    const errorResults = events.filter((event) => event.kind === "tool-result" && event.isError);
    expect(errorResults).toHaveLength(2);
  });

  it("ends with the result carrying cost, turns and session id", () => {
    expect(events.at(-1)).toMatchObject({
      kind: "result",
      subtype: "success",
      isError: false,
      sessionId: "a3afd3a2-7708-48a8-a749-501e98d49359",
      numTurns: 5,
      totalCostUsd: 0.3385298,
    });
  });

  it("skips hook, thinking-token and rate-limit noise", () => {
    expect(events.some((event) => event.kind === "unparseable")).toBe(false);
  });
});

describe("parseStreamLine edge cases", () => {
  it("returns nothing for a blank line", () => {
    expect(parseStreamLine("   ")).toEqual([]);
  });

  it("returns an unparseable event for malformed JSON", () => {
    expect(parseStreamLine("{not json")).toEqual([{ kind: "unparseable", raw: "{not json" }]);
  });

  it("returns an unparseable event for JSON without a type", () => {
    expect(parseStreamLine('{"foo":1}')).toEqual([{ kind: "unparseable", raw: '{"foo":1}' }]);
  });

  it("ignores unknown event types", () => {
    expect(parseStreamLine('{"type":"something_new"}')).toEqual([]);
  });

  it("returns an unparseable event when a known type has the wrong shape", () => {
    expect(parseStreamLine('{"type":"result","subtype":"success"}')[0]?.kind).toBe("unparseable");
  });

  it("truncates very long unparseable lines", () => {
    const [event] = parseStreamLine(`{${"x".repeat(2000)}`);
    expect(event?.kind === "unparseable" && event.raw.length).toBeLessThanOrEqual(501);
  });
});
