import { describe, expect, it } from "vitest";
import { classifyRunOutcome } from "../src/run-outcome.ts";

const CLEAN_EXIT = { outcome: "exited", exitCode: 0, stderrTail: "" } as const;
const SUCCESS = { isError: false, subtype: "success" };

describe("classifyRunOutcome", () => {
  it("succeeds on a clean exit after a successful result", () => {
    expect(classifyRunOutcome(CLEAN_EXIT, false, SUCCESS)).toEqual({ status: "succeeded", failureReason: null });
  });

  it("reports stopped whenever a stop was requested, even if the process exited non-zero", () => {
    expect(classifyRunOutcome({ outcome: "exited", exitCode: 1, stderrTail: "" }, true, null).status).toBe("stopped");
  });

  it("fails with the spawn error message", () => {
    expect(classifyRunOutcome({ outcome: "spawn-failed", message: "ENOENT claude" }, false, null)).toEqual({
      status: "failed",
      failureReason: "ENOENT claude",
    });
  });

  it("fails with exit code and stderr when no result was reported", () => {
    const outcome = classifyRunOutcome({ outcome: "exited", exitCode: 1, stderrTail: "auth required\n" }, false, null);

    expect(outcome).toEqual({ status: "failed", failureReason: "claude exited with code 1 before reporting a result: auth required" });
  });

  it("fails when the reported result is an error", () => {
    expect(classifyRunOutcome(CLEAN_EXIT, false, { isError: true, subtype: "error_max_turns" }).failureReason).toContain(
      "error_max_turns",
    );
  });

  it("fails when the exit code is non-zero despite a successful result", () => {
    expect(classifyRunOutcome({ outcome: "exited", exitCode: 2, stderrTail: "" }, false, SUCCESS).status).toBe("failed");
  });
});
