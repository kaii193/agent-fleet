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
// "3 failed", "2 failing", "Failures: 4": the count test runners print in their summary.
const FAILED_COUNT_PATTERN = /\b(\d+)\s+(?:failed|failing|failures?)\b|\bfail(?:ed|ures?)?:\s*(\d+)/gi;
// The check did not even get to run its tests: a build, type, syntax or import error.
const BUILD_ERROR_PATTERN = /error TS\d+|SyntaxError|Cannot find module|ModuleNotFoundError|ImportError|compil(?:e|ation) (?:error|failed)|build failed|failed to compile|undefined reference|cannot find symbol/i;

function failedCountOf(output: string): number | null {
  let count: number | null = null;
  for (const match of output.matchAll(FAILED_COUNT_PATTERN)) {
    const value = Number(match[1] ?? match[2]);
    if (Number.isFinite(value)) count = Math.max(count ?? 0, value);
  }
  return count;
}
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
  // Once a check has failed, the agent is fixing it: from then on only a better result counts.
  private isFixing = false;
  private eventAt = 0;
  private progressAt = 0;
  private betterResultAt = 0;
  private activeMsSinceBetterResult = 0;
  private fewestFailed: number | null = null;
  private readonly buildFailingCalls = new Set<string>();
  private readonly stillFailingCalls = new Set<string>();
  private readonly seenStates = new Set<string>();
  private returnsToEarlierState = 0;

  private readonly limits: WatchdogLimits;

  constructor(limits: WatchdogLimits, now: number) {
    this.limits = limits;
    this.startedAt = now;
    this.eventAt = now;
    this.progressAt = now;
    this.betterResultAt = now;
    this.lastTickAt = now;
  }

  // Returns a trip when the same call failed the same way too many times without progress.
  // `now` is when the event arrived; time before it is not counted against what it changed.
  observe(event: RunEvent, now?: number): WatchdogTrip | null {
    if (now !== undefined) this.eventAt = now;
    if (event.kind === "tool-call") {
      this.calls.set(event.toolUseId, `${event.toolName} ${targetOf(event.inputSummary)}`);
      return null;
    }
    if (event.kind !== "tool-result") return null;
    const call = this.calls.get(event.toolUseId);
    this.calls.delete(event.toolUseId);
    if (!call) return null;
    const failed = failedCountOf(event.summary);
    if (failed !== null && (this.fewestFailed === null || failed < this.fewestFailed)) {
      if (this.fewestFailed !== null) this.betterResult();
      this.fewestFailed = failed;
    }
    if (!event.isError && failed !== null && failed > 0) this.isFixing = true;
    if (!event.isError) {
      if (this.stillFailingCalls.delete(call)) this.betterResult();
      if (this.failingCalls.has(call)) this.progress();
      return null;
    }
    this.isFixing = true;
    this.stillFailingCalls.add(call);
    const isBuildError = BUILD_ERROR_PATTERN.test(event.summary);
    if (!isBuildError && this.buildFailingCalls.has(call)) {
      // It used to fail before its tests ran; now it gets to the tests: a step forward.
      this.buildFailingCalls.delete(call);
      this.betterResult();
    }
    if (isBuildError) this.buildFailingCalls.add(call);
    this.failingCalls.add(call);
    const failure = fingerprintFailure(call, event.summary);
    const key = failure;
    const count = (this.errorCounts.get(key) ?? 0) + 1;
    this.errorCounts.set(key, count);
    if (count < this.limits.repeatLimit) return null;
    return { kind: "repeating", detail: `\`${call}\` failed the same way ${count} times with no progress in between: ${failure.slice(call.length + 4, call.length + 204)}` };
  }

  // The worktree's state, read by the caller; a change is progress.
  // Coming back to a state the worktree was in earlier is counted: back and forth between two
  // versions is not progress, however often the files change.
  observeWorktree(fingerprint: string, now?: number): WatchdogTrip | null {
    if (now !== undefined) this.eventAt = now;
    const changed = this.worktreeFingerprint !== null && fingerprint !== this.worktreeFingerprint;
    if (this.worktreeFingerprint !== null) this.seenStates.add(this.worktreeFingerprint);
    this.worktreeFingerprint = fingerprint;
    if (!changed) return null;
    this.progress();
    if (!this.seenStates.has(fingerprint)) return null;
    this.returnsToEarlierState += 1;
    if (this.returnsToEarlierState < 2) return null;
    return { kind: "oscillating", detail: `the code went back to a version it had earlier in this run ${this.returnsToEarlierState} times, with no better result in between` };
  }

  // Called on a timer. Time spent waiting for a background command or a wake-up is not counted.
  // A call still waiting for its result (a foreground build or test, which Claude Code cuts off after
  // at most 10 minutes) counts as work but not as time without progress.
  tick(now: number, isWaiting: boolean): WatchdogTrip | null {
    const elapsed = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    if (isWaiting) return null;
    this.activeMs += elapsed;
    if (this.calls.size === 0) this.activeMsSinceProgress += Math.min(elapsed, now - this.progressAt);
    if (this.calls.size === 0 && this.isFixing) this.activeMsSinceBetterResult += Math.min(elapsed, now - this.betterResultAt);
    if (this.limits.noResultMinutes > 0 && this.activeMsSinceBetterResult >= this.limits.noResultMinutes * MS_PER_MINUTE) {
      return { kind: "no-result", detail: `${Math.floor(this.activeMsSinceBetterResult / MS_PER_MINUTE)} minutes of changes since a check failed, and no check got better: no failing command passes, no fewer tests fail, no build error became a test failure` };
    }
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

  private betterResult(): void {
    this.betterResultAt = this.eventAt;
    this.activeMsSinceBetterResult = 0;
    this.returnsToEarlierState = 0;
  }

  private progress(): void {
    this.progressAt = this.eventAt;
    this.activeMsSinceProgress = 0;
    this.errorCounts.clear();
    this.failingCalls.clear();
  }
}
