import { basename } from "node:path";
import type { RunEvent } from "@agent-fleet/shared";

const ACTIVITY_MAX_LENGTH = 120;
const TOOL_TARGET_PATTERN = /"(file_path|notebook_path|path|command|pattern|skill)":"((?:[^"\\]|\\.)*)/;
const FILE_TARGET_KEYS = new Set(["file_path", "notebook_path", "path"]);

function shorten(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length <= ACTIVITY_MAX_LENGTH ? singleLine : `${singleLine.slice(0, ACTIVITY_MAX_LENGTH)}…`;
}

function unescapeJsonFragment(fragment: string): string {
  return fragment.replace(/\\(["\\/])/g, "$1").replace(/\\n/g, " ");
}

function describeToolTarget(inputSummary: string): string {
  const match = TOOL_TARGET_PATTERN.exec(inputSummary);
  if (!match) return "";
  const [, key = "", rawValue = ""] = match;
  const value = unescapeJsonFragment(rawValue);
  return FILE_TARGET_KEYS.has(key) ? basename(value.replaceAll("\\", "/")) : value;
}

export function describeRunActivity(event: RunEvent): string | null {
  switch (event.kind) {
    case "session-started":
      return "Started in its worktree";
    case "tool-call":
      return shorten(`${event.toolName} ${describeToolTarget(event.inputSummary)}`);
    case "permission-denied":
      return shorten(`Blocked: ${event.toolName}`);
    case "assistant-text":
      return event.text.trim() ? shorten(event.text) : null;
    case "result":
      return `Turn ended (${event.subtype}); still running: waiting for its background command or the next goal check`;
    case "goal-feedback":
      return shorten(`Goal not met yet: ${event.text}`);
    case "goal-gave-up":
      return "Gave up: goal still not met at the round limit";
    case "tool-result":
    case "unparseable":
      return null;
  }
}

// A "result" event only ends one turn: Claude Code wakes the session again when a background
// command or the goal check finishes. The run is finished only when its process exits.
export function describeRunEnd(status: string): string {
  return `Finished: ${status}`;
}
