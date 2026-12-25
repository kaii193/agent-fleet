import type { Run, RunEvent } from "@agent-fleet/shared";

const COST_DECIMALS = 4;

export function formatCost(totalCostUsd: number | null): string {
  return totalCostUsd === null ? "no cost yet" : `$${totalCostUsd.toFixed(COST_DECIMALS)}`;
}

export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function isSameDay(left: Date, right: Date): boolean {
  return left.toDateString() === right.toDateString();
}

export function resumeTimesOf(run: Run, now: Date): string | null {
  const times = run.resumedAt ?? [];
  if (times.length === 0) return null;
  return times.map((at) => (isSameDay(new Date(at), now) ? formatClock(at) : formatDateTime(at))).join(", ");
}

export function describeResumes(run: Run, now: Date): string | null {
  const times = resumeTimesOf(run, now);
  return times && `Resumed at ${times} after Agent Fleet restarted`;
}

export function describeRunEvent(event: RunEvent): string {
  switch (event.kind) {
    case "session-started":
      return `Session ${event.sessionId} started in ${event.cwd} (${event.model})`;
    case "assistant-text":
      return event.text;
    case "tool-call":
      return `→ ${event.toolName} ${event.inputSummary}`;
    case "tool-result":
      return `${event.isError ? "✗" : "✓"} ${event.summary}`;
    case "permission-denied":
      return `⛔ ${event.toolName} denied: ${event.reason}`;
    case "result":
      return `Turn ended: ${event.subtype} after ${event.numTurns} turns, ${formatCost(event.totalCostUsd)} so far. The run goes on while a background command or the goal check runs.`;
    case "goal-feedback":
      return `🎯 Goal not met yet: ${event.text}`;
    case "goal-gave-up":
      return `🎯 Gave up: ${event.text}`;
    case "unparseable":
      return `Unrecognised output: ${event.raw}`;
  }
}
