import { basename } from "node:path";
import type { RunEvent } from "@agent-fleet/shared";
import { fingerprintFailure } from "./progress.ts";

// What a developer tried that did not work, read from its run's own events rather than from what it
// says: each attempt is the files it changed, then the check that still failed after them. The
// next session reads this so it does not try the same thing again.

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const FILE_PATTERN = /"(?:file_path|notebook_path)":"((?:[^"\\]|\\.)*)"/;
const COMMAND_PATTERN = /"command":"((?:[^"\\]|\\.)*)"/;
const MAX_ATTEMPTS = 8;
const MAX_FAILURE_LENGTH = 160;

export function triedFrom(events: readonly RunEvent[], runLabel: string): string[] {
  const calls = new Map<string, { tool: string; target: string }>();
  let edited = new Set<string>();
  const attempts: string[] = [];
  for (const event of events) {
    if (event.kind === "tool-call") {
      const file = FILE_PATTERN.exec(event.inputSummary)?.[1];
      const command = COMMAND_PATTERN.exec(event.inputSummary)?.[1];
      calls.set(event.toolUseId, { tool: event.toolName, target: file ? basename(file.replaceAll("\\\\", "/")) : (command ?? "").replace(/\\"/g, '"') });
      continue;
    }
    if (event.kind !== "tool-result") continue;
    const call = calls.get(event.toolUseId);
    if (!call) continue;
    if (EDIT_TOOLS.has(call.tool)) {
      if (!event.isError && call.target) edited.add(call.target);
      continue;
    }
    if (call.tool !== "Bash" || edited.size === 0) continue;
    if (event.isError) {
      const failure = fingerprintFailure(call.target, event.summary).slice(call.target.length + 4, call.target.length + 4 + MAX_FAILURE_LENGTH);
      attempts.push(`changed ${[...edited].join(", ")} → \`${call.target}\` still failed: ${failure} (${runLabel})`);
    }
    edited = new Set();
  }
  return [...new Set(attempts)].slice(-MAX_ATTEMPTS);
}
