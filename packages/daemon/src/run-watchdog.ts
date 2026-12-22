import type { RunEvent, RunWatchdogKind, WatchdogSettings } from "@agent-fleet/shared";
import { fingerprintFailure } from "./progress.ts";

// Watches one developer run from the inside, while it is still running. The judge between rounds
// only sees a run once it ends; an agent that keeps busy on the same failing step never ends on its
// own. The watchdog ends such a run, and the task goes on with a new session in its next round.
//
// Progress here is only a change a person could check: the worktree changed, or a command that
// failed now passes. What the agent says, notes it writes for itself and repeated successful
// commands (waiting for a server) are not progress, and are not counted against it either.

export interface WatchdogTrip {
  kind: RunWatchdogKind;
  detail: string;
}

export interface WatchdogLimits extends WatchdogSettings {
  // Minutes of wall clock the run may use before the task's own hours run out; null for no limit.
  wallMinutes: number | null;
}

const MS_PER_MINUTE = 60_000;
const TARGET_PATTERN = /"(file_path|notebook_path|path|command|pattern|url)":"((?:[^"\\]|\\.)*)/;

function targetOf(inputSummary: string): string {
  return (TARGET_PATTERN.exec(inputSummary)?.[2] ?? inputSummary).replace(/\s+/g, " ").trim().slice(0, 200);
}

export class RunWatchdog {
  private readonly calls = new Map<string, string>();
  private readonly errorCounts = new Map<string, number>();
  private readonly failingCalls = new Set<string>();
  private activeMs = 0;
  private activeMsSinceProgress = 0;
  private lastTickAt: number;
  private readonly startedAt: number;
  private worktreeFingerprint: string | null = null;

  private readonly limits: WatchdogLimits;

  constructor(limits: WatchdogLimits, now: number) {
    this.limits = limits;
    this.startedAt = now;
    this.lastTickAt = now;
  }

  // Returns a trip when the same call failed the same way too many times without progress.
  observe(event: RunEvent): WatchdogTrip | null {
    if (event.kind === "tool-call") {
      this.calls.set(event.toolUseId, `${event.toolName} ${targetOf(event.inputSummary)}`);
      return null;
    }
    if (event.kind !== "tool-result") return null;
    const call = this.calls.get(event.toolUseId);
    this.calls.delete(event.toolUseId);
    if (!call) return null;
    if (!event.isError) {
      if (this.failingCalls.has(call)) this.progress();
      return null;
    }
    this.failingCalls.add(call);
    const failure = fingerprintFailure(call, event.summary);
    const key = failure;
    const count = (this.errorCounts.get(key) ?? 0) + 1;
    this.errorCounts.set(key, count);
    if (count < this.limits.repeatLimit) return null;
    return { kind: "repeating", detail: `\`${call}\` failed the same way ${count} times with no progress in between: ${failure.slice(call.length + 4, call.length + 204)}` };
  }

  // The worktree's state, read by the caller; a change is progress.
  observeWorktree(fingerprint: string): void {
    if (this.worktreeFingerprint !== null && fingerprint !== this.worktreeFingerprint) this.progress();
    this.worktreeFingerprint = fingerprint;
  }

  // Called on a timer. Time spent waiting for a background command or a wake-up is not counted.
  // A call still waiting for its result (a foreground build or test, which Claude Code cuts off after
  // at most 10 minutes) counts as work but not as time without progress.
  tick(now: number, isWaiting: boolean): WatchdogTrip | null {
    const elapsed = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    if (isWaiting) return null;
    this.activeMs += elapsed;
    if (this.calls.size === 0) this.activeMsSinceProgress += elapsed;
    if (this.limits.noProgressMinutes > 0 && this.activeMsSinceProgress >= this.limits.noProgressMinutes * MS_PER_MINUTE) {
      return { kind: "no-progress", detail: `${Math.floor(this.activeMsSinceProgress / MS_PER_MINUTE)} minutes of work changed nothing in the worktree and turned no failing command into a passing one` };
    }
    if (this.limits.activeMinutes > 0 && this.activeMs >= this.limits.activeMinutes * MS_PER_MINUTE) {
      return { kind: "run-cap", detail: `the run worked for ${Math.floor(this.activeMs / MS_PER_MINUTE)} minutes, the most one run may` };
    }
    if (this.limits.wallMinutes !== null && now - this.startedAt >= this.limits.wallMinutes * MS_PER_MINUTE) {
      return { kind: "task-hours", detail: `the task's hours ran out while this run was working (${Math.floor((now - this.startedAt) / MS_PER_MINUTE)} minutes in this run)` };
    }
    return null;
  }

  private progress(): void {
    this.activeMsSinceProgress = 0;
    this.errorCounts.clear();
    this.failingCalls.clear();
  }
}
