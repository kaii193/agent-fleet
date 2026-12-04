import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

export interface ClaudeRunOptions {
  worktreeName: string;
  allowedTools: readonly string[];
  maxTurns: number | null;
  maxBudgetUsd: number | null;
  model?: string;
  appendSystemPromptFile?: string;
  addDirs?: readonly string[];
  claudeMdExcludes?: readonly string[];
  deniedTools?: readonly string[];
}

export class InvalidRunOptionsError extends Error {
  override name = "InvalidRunOptionsError";
}

const WORKTREE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

const SHELL_TOOLS = ["Bash", "PowerShell"] as const;

const BUNDLED_AGENT_TOOLS_DIR = resolve(import.meta.dirname, "..", "agent-tools");
const SOURCE_AGENT_TOOLS_DIR = resolve(import.meta.dirname, "..", "..", "..", "scripts", "agent-tools");

export const AGENT_TOOLS_DIR = existsSync(BUNDLED_AGENT_TOOLS_DIR) ? BUNDLED_AGENT_TOOLS_DIR : SOURCE_AGENT_TOOLS_DIR;

function permissionPathOf(directory: string): string {
  const portable = directory.replaceAll("\\", "/");
  const drive = /^([A-Za-z]):\/(.*)$/.exec(portable);
  return drive ? `//${drive[1]?.toLowerCase()}/${drive[2]}` : `/${portable}`;
}

const ENFORCED_SETTINGS = {
  permissions: {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    deny: ["Read(**/.env)", "Edit(**/.env)", `Edit(${permissionPathOf(AGENT_TOOLS_DIR)}/**)`],
  },
  worktree: { baseRef: "head" },
};

// Claude Code matches claudeMdExcludes with picomatch, which treats a backslash as an
// escape: a Windows path with backslashes silently excludes nothing.
function toExcludePattern(path: string): string {
  const expanded = path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? homedir() + path.slice(1) : path;
  return expanded.replaceAll("\\", "/");
}

// Since Claude Code 2.1.336, blockReadsOutsideWorkingDirectories denies every shell command in
// dontAsk mode, because a command's reads cannot be proven to stay inside the working directories.
// A run that may use the shell can read anywhere through it anyway, so it drops only that flag.
function buildSettings(claudeMdExcludes: readonly string[], allowsShell: boolean): string {
  const permissions = allowsShell ? { ...ENFORCED_SETTINGS.permissions, blockReadsOutsideWorkingDirectories: false } : ENFORCED_SETTINGS.permissions;
  const settings = { ...ENFORCED_SETTINGS, permissions };
  if (claudeMdExcludes.length === 0) return JSON.stringify(settings);
  return JSON.stringify({ ...settings, claudeMdExcludes: claudeMdExcludes.map(toExcludePattern) });
}

function assertValidRunOptions(options: ClaudeRunOptions): void {
  if (!WORKTREE_NAME_PATTERN.test(options.worktreeName)) {
    throw new InvalidRunOptionsError(`Invalid worktree name "${options.worktreeName}": use lowercase letters, digits and dashes`);
  }
  if (options.allowedTools.length === 0) {
    throw new InvalidRunOptionsError("allowedTools must contain at least one tool");
  }
  if (options.maxTurns !== null && (!Number.isInteger(options.maxTurns) || options.maxTurns < 1)) {
    throw new InvalidRunOptionsError(`maxTurns must be a positive integer or no limit, got ${options.maxTurns}`);
  }
  if (options.maxBudgetUsd !== null && (!Number.isFinite(options.maxBudgetUsd) || options.maxBudgetUsd <= 0)) {
    throw new InvalidRunOptionsError(`maxBudgetUsd must be a positive number or no limit, got ${options.maxBudgetUsd}`);
  }
}

function isToolAllowed(tool: string, allowedTools: readonly string[]): boolean {
  return allowedTools.some((entry) => entry === tool || entry.startsWith(`${tool}(`));
}

function listShellToolsToDeny(allowedTools: readonly string[]): string[] {
  return SHELL_TOOLS.filter((tool) => !isToolAllowed(tool, allowedTools));
}

export function buildClaudeArgs(options: ClaudeRunOptions): string[] {
  assertValidRunOptions(options);
  const deniedShellTools = listShellToolsToDeny(options.allowedTools);

  const args = [
    "-p",
    "--worktree",
    options.worktreeName,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "dontAsk",
    "--strict-mcp-config",
    "--settings",
    buildSettings(options.claudeMdExcludes ?? [], deniedShellTools.length < SHELL_TOOLS.length),
    "--allowedTools",
    options.allowedTools.join(","),
  ];

  if (options.maxTurns !== null) args.push("--max-turns", String(options.maxTurns));
  if (options.maxBudgetUsd !== null) args.push("--max-budget-usd", String(options.maxBudgetUsd));

  const deniedTools = [...deniedShellTools, ...(options.deniedTools ?? [])];
  if (deniedTools.length > 0) args.push("--disallowedTools", deniedTools.join(","));
  if (options.model) args.push("--model", options.model);
  if (options.appendSystemPromptFile) args.push("--append-system-prompt-file", options.appendSystemPromptFile);
  for (const directory of [...(options.addDirs ?? []), AGENT_TOOLS_DIR]) args.push("--add-dir", directory);
  return args;
}
