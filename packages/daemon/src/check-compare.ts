import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { killProcessTree } from "./process-tree.ts";

export interface CheckResult {
  command: string;
  exitCode: number | null;
  tail: string;
  isTimedOut: boolean;
}

export interface CheckComparison {
  repository: string;
  inWorktree: CheckResult[];
  atBase: CheckResult[];
}

const CHECK_TIMEOUT_MS = 15 * 60 * 1000;
export const UTF8_ENV: Readonly<Record<string, string>> = { PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
const OUTPUT_TAIL_CHARS = 2500;
const GIT_BASH_CANDIDATES = [process.env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"];
const SHELL = process.platform === "win32" ? (GIT_BASH_CANDIDATES.find((candidate) => candidate && existsSync(candidate)) ?? "bash") : "sh";
const CHECK_COMMAND_PATTERN = /\b(test|tests|pytest|vitest|jest|lint|check|typecheck|validate)\b/i;
const NO_TESTS_PATTERN = /no tests ran|collected 0 items|no test files found|no tests found/i;

const PASSED_TESTS_PATTERN = /[1-9]\d* (?:passed|passing)|\b(?:pass|passed):? [1-9]/i;

export function isCheckCommand(command: string): boolean {
  return CHECK_COMMAND_PATTERN.test(command);
}

export function hasNoTests(result: CheckResult): boolean {
  return result.exitCode !== 0 && NO_TESTS_PATTERN.test(result.tail);
}

// A runner told to accept an empty run (vitest run --passWithNoTests) exits 0 having proven nothing.
export function passedWithoutTests(result: CheckResult): boolean {
  return result.exitCode === 0 && NO_TESTS_PATTERN.test(result.tail) && !PASSED_TESTS_PATTERN.test(result.tail);
}

function keepTail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : `…${text.slice(-OUTPUT_TAIL_CHARS)}`;
}

// Starts a long-lived service (a "Ready when" start command) and leaves it running on its own.
export function startDetached(command: string, cwd: string): void {
  const child = spawn(SHELL, ["-c", command], { cwd, detached: true, windowsHide: true, stdio: "ignore", env: { ...process.env, ...UTF8_ENV } });
  child.on("error", () => undefined);
  child.unref();
}

export function runCheck(command: string, cwd: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<CheckResult> {
  return new Promise((resolve) => {
    let output = "";
    let isTimedOut = false;
    const child = spawn(SHELL, ["-c", command], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...UTF8_ENV } });
    const timer = setTimeout(() => {
      isTimedOut = true;
      // Killing the shell alone leaves what it runs going, with the output still open. A child the
      // shell left behind before it ended is not found any more, but nobody waits for it either.
      const kill = child.pid === undefined ? Promise.resolve() : killProcessTree(child.pid);
      kill
        .catch(() => child.kill())
        .finally(() => resolve({ command, exitCode: null, tail: output.trim(), isTimedOut }));
    }, timeoutMs);
    const collect = (chunk: Buffer) => {
      output = keepTail(output + chunk.toString("utf8"));
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ command, exitCode: null, tail: `could not start: ${error.message}`, isTimedOut: false });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ command, exitCode, tail: output.trim(), isTimedOut });
    });
  });
}

export async function runChecks(commands: readonly string[], cwd: string, timeoutMs?: number): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const command of commands) results.push(await runCheck(command, cwd, timeoutMs));
  return results;
}

// What kind of failure a check output shows (docs/design/phase-3-finish-or-stop.md, 5.4). Code is the
// default: a wrong class costs a round at most, while a stop on a code failure would be wrong.
export type CheckFailureClass = "code" | "transient" | "environment" | "permission";

const PERMISSION_PATTERN = /command not found|is not recognized as an internal or external command|EACCES: permission denied, (?:spawn|open)|denied by your permission settings|not allowed by your permission/i;
const ENVIRONMENT_PATTERN = /(?:environment variable|env var)\S* [`'"]?[A-Z][A-Z0-9_]+[`'"]? (?:is )?(?:not set|missing|required)|missing (?:required )?(?:environment|env) variable|KeyError: '[A-Z][A-Z0-9_]+'|invalid (?:api|x-api) key|incorrect api key|api key (?:is )?(?:invalid|missing|not set)|database "[^"]+" does not exist|role "[^"]+" does not exist/i;
const TRANSIENT_PATTERN = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|(?<!\.)\b(?:429|50[234])\b(?![:.]\d)|too many requests|rate limit|bad gateway|service unavailable|gateway timeout|temporarily unavailable|not ready|starting up|connection refused/i;

export function classifyCheckFailure(result: CheckResult): CheckFailureClass {
  if (!isFailure(result) || result.isTimedOut) return "code";
  const text = result.tail;
  if (result.exitCode === 127 || PERMISSION_PATTERN.test(text)) return "permission";
  if (ENVIRONMENT_PATTERN.test(text)) return "environment";
  if (TRANSIENT_PATTERN.test(text)) return "transient";
  return "code";
}

export function firstMatchingLine(result: CheckResult): string {
  const lines = result.tail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => PERMISSION_PATTERN.test(line) || ENVIRONMENT_PATTERN.test(line) || TRANSIENT_PATTERN.test(line)) ?? lines.at(-1) ?? "(no output)";
}

export function isFailure(result: CheckResult): boolean {
  return result.isTimedOut || (result.exitCode !== 0 && !hasNoTests(result));
}

export function describeResult(result: CheckResult): string {
  const status = result.isTimedOut ? "timed out" : result.exitCode === 0 ? "passed" : hasNoTests(result) ? "found no tests to run (not a failure of this code)" : `failed (exit ${result.exitCode ?? "none"})`;
  return [`- \`${result.command}\`: **${status}**`, "", "```", result.tail || "(no output)", "```"].join("\n");
}

export function describeComparisons(comparisons: readonly CheckComparison[]): string {
  if (comparisons.length === 0) return "No repository of this task has allowed check commands, so nothing was run.";
  return comparisons
    .map((comparison) =>
      [
        `## ${comparison.repository}`,
        "",
        "### In the task's worktree (with its changes)",
        ...comparison.inWorktree.map(describeResult),
        "",
        "### At the base commit (without the task's changes, same environment)",
        ...comparison.atBase.map(describeResult),
      ].join("\n"),
    )
    .join("\n\n");
}
