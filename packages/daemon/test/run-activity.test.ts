import { describe, expect, it } from "vitest";
import { describeRunActivity } from "../src/run-activity.ts";

describe("describeRunActivity", () => {
  it("names the tool and the file it touches, without the folder", () => {
    const event = {
      kind: "tool-call",
      toolUseId: "t1",
      toolName: "Edit",
      inputSummary: String.raw`{"file_path":"C:\\GoFind\\Projects\\mvp\\.claude\\worktrees\\run-1\\apps\\api\\alerts.service.ts","old_string":"a"}`,
    } as const;

    expect(describeRunActivity(event)).toBe("Edit alerts.service.ts");
  });

  it("shows the command for a shell tool", () => {
    const event = { kind: "tool-call", toolUseId: "t1", toolName: "Bash", inputSummary: '{"command":"npm test","description":"run"}' } as const;

    expect(describeRunActivity(event)).toBe("Bash npm test");
  });

  it("still names the tool when the input was truncated before any target", () => {
    const event = { kind: "tool-call", toolUseId: "t1", toolName: "Glob", inputSummary: '{"other":"x' } as const;

    expect(describeRunActivity(event)).toBe("Glob");
  });

  it("reports a blocked action", () => {
    expect(describeRunActivity({ kind: "permission-denied", toolName: "Write", reason: "outside" })).toBe("Blocked: Write");
  });

  it("uses the agent's message on one shortened line", () => {
    const activity = describeRunActivity({ kind: "assistant-text", text: `Line one\nline two ${"x".repeat(300)}` });

    expect(activity?.startsWith("Line one line two")).toBe(true);
    expect(activity?.length).toBeLessThanOrEqual(121);
  });

  it("keeps the previous activity for tool results, empty text and unparseable lines", () => {
    expect(describeRunActivity({ kind: "tool-result", toolUseId: "t1", isError: false, summary: "ok" })).toBeNull();
    expect(describeRunActivity({ kind: "assistant-text", text: "   " })).toBeNull();
    expect(describeRunActivity({ kind: "unparseable", raw: "{" })).toBeNull();
  });

  it("marks the end of the run", () => {
    const result = { kind: "result", subtype: "success", isError: false, sessionId: "s", numTurns: 2, totalCostUsd: 0.1, resultText: "" } as const;

    expect(describeRunActivity(result)).toBe("Turn ended (success); still running: waiting for its background command or the next goal check");
  });
});
