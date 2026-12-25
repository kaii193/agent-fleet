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
  resumeSessionId?: string;
}

export class InvalidRunOptionsError extends Error {
  override name = "InvalidRunOptionsError";
}

const WORKTREE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

const BUNDLED_AGENT_TOOLS_DIR = resolve(import.meta.dirname, "..", "agent-tools");
const SOURCE_AGENT_TOOLS_DIR = resolve(import.meta.dirname, "..", "..", "..", "scripts", "agent-tools");

export const AGENT_TOOLS_DIR = existsSync(BUNDLED_AGENT_TOOLS_DIR) ? BUNDLED_AGENT_TOOLS_DIR : SOURCE_AGENT_TOOLS_DIR;

// Claude Code's auto mode refuses rm, del and unlink as destructive, so every agent deletes a
// file in its worktree through this tool, which is pre-approved and refuses .git, .env and
// anything outside the worktree.
export const REMOVE_FILE_COMMAND = `node "${AGENT_TOOLS_DIR.replaceAll("\\", "/")}/remove-file.mjs"`;

function permissionPathOf(directory: string): string {
  const portable = directory.replaceAll("\\", "/");
  const drive = /^([A-Za-z]):\/(.*)$/.exec(portable);
  return drive ? `//${drive[1]?.toLowerCase()}/${drive[2]}` : `/${portable}`;
}

// Agents run like Claude Code in a terminal with auto mode: any tool, any directory, with Claude
// Code's own classifier stopping dangerous actions. Only what no unattended agent may touch is denied.
const ENFORCED_SETTINGS = {
  permissions: {
    deny: ["Read(**/.env)", "Edit(**/.env)", "Edit(**/deploy/**)", "Edit(**/.github/**)", `Edit(${permissionPathOf(AGENT_TOOLS_DIR)}/**)`],
  },
};

// Claude Code matches claudeMdExcludes with picomatch, which treats a backslash as an
// escape: a Windows path with backslashes silently excludes nothing.
function toExcludePattern(path: string): string {
  const expanded = path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? homedir() + path.slice(1) : path;
  return expanded.replaceAll("\\", "/");
}

function buildSettings(claudeMdExcludes: readonly string[]): string {
  if (claudeMdExcludes.length === 0) return JSON.stringify(ENFORCED_SETTINGS);
  return JSON.stringify({ ...ENFORCED_SETTINGS, claudeMdExcludes: claudeMdExcludes.map(toExcludePattern) });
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

export function buildClaudeArgs(options: ClaudeRunOptions): string[] {
  assertValidRunOptions(options);

  // The run starts inside the worktree agent-fleet prepared, not through --worktree: Claude Code's
  // worktree isolation refuses any shell command containing the word "eval", even a folder name.
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    "auto",
    "--strict-mcp-config",
    "--settings",
    buildSettings(options.claudeMdExcludes ?? []),
    "--allowedTools",
    [...options.allowedTools, `Bash(${REMOVE_FILE_COMMAND}:*)`].join(","),
  ];

  if (options.maxTurns !== null) args.push("--max-turns", String(options.maxTurns));
  if (options.maxBudgetUsd !== null) args.push("--max-budget-usd", String(options.maxBudgetUsd));

  const deniedTools = options.deniedTools ?? [];
  if (deniedTools.length > 0) args.push("--disallowedTools", deniedTools.join(","));
  if (options.model) args.push("--model", options.model);
  if (options.resumeSessionId) args.push("--resume", options.resumeSessionId);
  if (options.appendSystemPromptFile) args.push("--append-system-prompt-file", options.appendSystemPromptFile);
  for (const directory of [...(options.addDirs ?? []), AGENT_TOOLS_DIR]) args.push("--add-dir", directory);
  return args;
}
