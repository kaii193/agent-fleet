import type { RunEvent, RunWatchdogKind, WatchdogSettings } from "@agent-fleet/shared";
import { commandParts } from "./command-parts.ts";
import { fingerprintFailure } from "./progress.ts";

// Watches one developer run from the inside, while it is still running. The judge between rounds
// only sees a run once it ends; an agent that keeps busy on the same failing step never ends on its
// own. The watchdog ends such a run, and the task goes on with a new session in its next round.
//
// Progress here is only a change a person could check: a file changed, or a command that failed now
// passes. What the agent says and repeated successful commands (waiting for a server) are not
// progress, and are not counted against it either. Ending a run that was doing well costs more than
// ending a stuck one late, so anything unclear counts in the agent's favour.

export interface WatchdogTrip {
  kind: RunWatchdogKind;
  detail: string;
}

export interface WatchdogLimits extends WatchdogSettings {
  // Minutes of wall clock the run may use before the task's own hours run out; null for no limit.
  wallMinutes: number | null;
  // The task's own checks (gates, acceptance and proof commands), whatever their names look like.
  checkCommands?: readonly string[];
}

const MS_PER_MINUTE = 60_000;
// "3 failed", "2 failing", "Failures: 4": the count test runners print in their summary.
const FAILED_COUNT_PATTERN = /\b(\d+)\s+(?:failed|failing|failures?)\b|\bfail(?:ed|ures?)?:\s*(\d+)/gi;
// The check did not even get to run its tests: a build, type, syntax or import error.
const BUILD_ERROR_PATTERN = /error TS\d+|SyntaxError|Cannot find module|ModuleNotFoundError|ImportError|compil(?:e|ation) (?:error|failed)|build failed|failed to compile|undefined reference|cannot find symbol/i;
const TARGET_PATTERN = /"(file_path|notebook_path|path|command|pattern|url)":"((?:[^"\\]|\\.)*)/;
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// Commands that only look: "grep -rn test src" finding nothing is not a failing check.
const LOOKING_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "find", "ls", "dir", "cat", "head", "tail", "less", "sed", "awk", "echo", "printf", "git", "which", "where", "type", "cd", "pwd", "test", "[", "wc", "sort", "uniq", "diff", "cmp", "stat", "tree", "ps", "sleep", "mkdir", "rm", "cp", "mv", "touch", "jq", "xargs", "select-string", "get-content", "get-childitem"]);
const CHECK_PATTERN = /\b(tests?|pytest|vitest|jest|mocha|playwright|cypress|lint|check|typecheck|tsc|build|compile|validate|verify|eval|clippy|mypy|ruff|eslint|oxlint)\b/i;

function failedCountOf(output: string): number | null {
  let count: number | null = null;
  for (const match of output.matchAll(FAILED_COUNT_PATTERN)) {
    const value = Number(match[1] ?? match[2]);
    if (Number.isFinite(value)) count = Math.max(count ?? 0, value);
  }
  return count;
}

function targetOf(inputSummary: string): string {
  return (TARGET_PATTERN.exec(inputSummary)?.[2] ?? inputSummary).replace(/\\"/g, '"').replace(/\s+/g, " ").trim().slice(0, 200);
}

export function isCheckCall(command: string, known: readonly string[] = []): boolean {
  if (known.some((check) => command.includes(check))) return true;
  return commandParts(command).some((part) => {
    const program = part.split(/\s+/)[0]?.toLowerCase() ?? "";
    return !LOOKING_COMMANDS.has(program) && CHECK_PATTERN.test(part);
  });
}

interface Call {
  label: string;
  tool: string;
  target: string;
}

interface CheckState {
  isFailing: boolean;
  fewestFailed: number | null;
  isBuildError: boolean;
}

export class RunWatchdog {
  private readonly calls = new Map<string, Call>();
  private readonly errorCounts = new Map<string, number>();
  private readonly failingCalls = new Set<string>();
  // Each check on its own: "0 failed" in one test file says nothing about the whole suite.
  private readonly checks = new Map<string, CheckState>();
  private activeMs = 0;
  private activeMsSinceProgress = 0;
  private activeMsSinceBetterResult = 0;
  private lastTickAt: number;
  private startedAt: number;
  private eventAt: number;
  private progressAt: number;
  private betterResultAt: number;
  private worktreeFingerprint: string | null = null;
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
      const target = targetOf(event.inputSummary);
      this.calls.set(event.toolUseId, { label: `${event.toolName} ${target}`, tool: event.toolName, target });
      return null;
    }
    if (event.kind !== "tool-result") return null;
    const call = this.calls.get(event.toolUseId);
    this.calls.delete(event.toolUseId);
    if (!call) return null;
    // An edit that went through is a change, seen here at once instead of at the next tick.
    if (EDIT_TOOLS.has(call.tool) && !event.isError) this.progress();
    if (SHELL_TOOLS.has(call.tool) && isCheckCall(call.target, this.limits.checkCommands)) this.observeCheck(call.target, event.isError, event.summary);
    if (!event.isError) {
      if (this.failingCalls.has(call.label)) this.progress();
      return null;
    }
    this.failingCalls.add(call.label);
    // Fingerprints leave numbers out, so the count goes back in: 9 failed, then 5, is not the same.
    const failure = fingerprintFailure(call.label, event.summary);
    const key = `${failure}\n${failedCountOf(event.summary) ?? ""}`;
    const count = (this.errorCounts.get(key) ?? 0) + 1;
    this.errorCounts.set(key, count);
    if (count < this.limits.repeatLimit) return null;
    return { kind: "repeating", detail: `\`${call.label}\` failed the same way ${count} times with no progress in between: ${failure.slice(call.label.length + 4, call.label.length + 204)}` };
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

  // The machine slept: the agent did nothing in that time, so nothing is counted for it.
  skip(ms: number): void {
    this.startedAt += ms;
    this.lastTickAt += ms;
    this.progressAt += ms;
    this.betterResultAt += ms;
  }

  // Called on a timer. Time spent waiting for a background command or a wake-up is not counted.
  // A call still waiting for its result (a foreground build or test, which Claude Code cuts off after
  // at most 10 minutes) counts as work but not as time without progress.
  tick(now: number, isWaiting: boolean): WatchdogTrip | null {
    const elapsed = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    if (isWaiting) return null;
    this.activeMs += elapsed;
    if (this.calls.size === 0) this.activeMsSinceProgress += Math.min(elapsed, Math.max(0, now - this.progressAt));
    if (this.calls.size === 0 && this.isFixing()) this.activeMsSinceBetterResult += Math.min(elapsed, Math.max(0, now - this.betterResultAt));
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

  // While a check fails, the agent is fixing it, and only a better result counts. With every check
  // it ran passing again, it is writing new code, and that clock stands still.
  private isFixing(): boolean {
    return [...this.checks.values()].some((check) => check.isFailing);
  }

  private observeCheck(command: string, isError: boolean, output: string): void {
    const failed = failedCountOf(output);
    const isFailing = isError || (failed !== null && failed > 0);
    const before = this.checks.get(command);
    if (!isFailing) {
      if (!before || before.isFailing) this.betterResult();
      this.checks.set(command, { isFailing: false, fewestFailed: null, isBuildError: false });
      // A wider run that passes ("pnpm test") covers the narrower ones it includes ("pnpm test cart").
      for (const [other, state] of this.checks) if (state.isFailing && other.startsWith(`${command} `)) this.checks.set(other, { isFailing: false, fewestFailed: null, isBuildError: false });
      return;
    }
    const isBuildError = BUILD_ERROR_PATTERN.test(output);
    if (!this.isFixing()) this.betterResult();
    else if (before?.isFailing) {
      const hasFewer = failed !== null && before.fewestFailed !== null && failed < before.fewestFailed;
      const reachedTests = before.isBuildError && !isBuildError;
      if (hasFewer || reachedTests) this.betterResult();
    }
    const fewestFailed = failed === null ? (before?.fewestFailed ?? null) : Math.min(failed, before?.fewestFailed ?? failed);
    this.checks.set(command, { isFailing: true, fewestFailed, isBuildError: before?.isFailing ? before.isBuildError && isBuildError : isBuildError });
  }

  // Also called when a check first fails: the clock starts there.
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
