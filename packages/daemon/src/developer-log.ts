import type { RunEvent } from "@agent-fleet/shared";

const MAX_LOG_LINES = 80;
const TEXT_LENGTH = 400;
const INPUT_LENGTH = 240;
const RESULT_LENGTH = 240;
const GOAL_PREFIX_PATTERN = /^\[[\s\S]*?\]\]:\s*/;

function oneLine(text: string, length: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= length ? flat : `${flat.slice(0, length)}…`;
}

function describeEvent(event: RunEvent): string | null {
  switch (event.kind) {
    case "assistant-text":
      return event.text.trim() ? `said: ${oneLine(event.text, TEXT_LENGTH)}` : null;
    case "tool-call":
      return `ran ${event.toolName}: ${oneLine(event.inputSummary, INPUT_LENGTH)}`;
    case "tool-result":
      return `${event.isError ? "error" : "got"}: ${oneLine(event.summary, RESULT_LENGTH)}`;
    case "permission-denied":
      return `blocked ${event.toolName}: ${oneLine(event.reason, RESULT_LENGTH)}`;
    case "goal-feedback":
      return `goal check said: ${oneLine(event.text.replace(GOAL_PREFIX_PATTERN, ""), TEXT_LENGTH)}`;
    case "goal-gave-up":
      return "gave up: the goal was still not met at the round limit";
    case "result":
      return `ended its turn: ${oneLine(event.resultText, TEXT_LENGTH)}`;
    case "session-started":
      return "started a session";
    case "unparseable":
      return null;
  }
}

export function describeRunLog(events: readonly RunEvent[]): string {
  const lines = events.map(describeEvent).filter((line): line is string => line !== null);
  if (lines.length === 0) return "The run left no log.";
  const shown = lines.slice(-MAX_LOG_LINES);
  const skipped = lines.length - shown.length;
  return [skipped > 0 ? `(${skipped} earlier lines left out)` : "", ...shown.map((line) => `- ${line}`)].filter(Boolean).join("\n");
}
