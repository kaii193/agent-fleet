import type { RunStatus } from "@agent-fleet/shared";
import type { ClaudeRunExit } from "./run-executor.ts";

export interface ReportedResult {
  isError: boolean;
  subtype: string;
}

export interface RunOutcome {
  status: Extract<RunStatus, "succeeded" | "failed" | "stopped">;
  failureReason: string | null;
}

function failed(failureReason: string): RunOutcome {
  return { status: "failed", failureReason };
}

export function classifyRunOutcome(exit: ClaudeRunExit, isStopRequested: boolean, reportedResult: ReportedResult | null): RunOutcome {
  if (isStopRequested) return { status: "stopped", failureReason: null };
  if (exit.outcome === "spawn-failed") return failed(exit.message);
  if (!reportedResult) {
    return failed(`claude exited with code ${exit.exitCode} before reporting a result: ${exit.stderrTail.trim()}`);
  }
  if (reportedResult.isError || exit.exitCode !== 0) {
    return failed(`claude reported ${reportedResult.subtype} (exit code ${exit.exitCode})`);
  }
  return { status: "succeeded", failureReason: null };
}
