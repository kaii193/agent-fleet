import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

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

export function isCheckCommand(command: string): boolean {
  return CHECK_COMMAND_PATTERN.test(command);
}

export function hasNoTests(result: CheckResult): boolean {
  return result.exitCode !== 0 && NO_TESTS_PATTERN.test(result.tail);
}

function keepTail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : `…${text.slice(-OUTPUT_TAIL_CHARS)}`;
}

export function runCheck(command: string, cwd: string): Promise<CheckResult> {
  return new Promise((resolve) => {
    let output = "";
    let isTimedOut = false;
    const child = spawn(SHELL, ["-c", command], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...UTF8_ENV } });
    const timer = setTimeout(() => {
      isTimedOut = true;
      child.kill();
    }, CHECK_TIMEOUT_MS);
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

export async function runChecks(commands: readonly string[], cwd: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const command of commands) results.push(await runCheck(command, cwd));
  return results;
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
