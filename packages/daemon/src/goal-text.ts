import type { TaskDecision } from "@agent-fleet/shared";

export const GOAL_CONDITION_LIMIT = 4000;
export const MAX_DECISION_LENGTH = 600;

const GOAL_EVIDENCE_RULES =
  "How to judge this goal, whoever wrote it: count only what this session can show, through the developer's allowed commands and by reading files. The developer cannot run git or tools outside its allowed commands, its successful commands print no exit code, and it has no real services. A part of the goal that needs git history or a diff, an exit code, the full output pasted, a tool the developer may not run, or a real environment is judged by reading the code and the summary lines instead, and never alone makes the goal not met. A real model that one of the allowed commands calls, such as an eval script, is not a real environment: its summary lines count, and a threshold they miss makes the goal not met.";

export function withEvidenceRules(condition: string): string {
  return `${condition.trim()} (${GOAL_EVIDENCE_RULES})`;
}

export function withDecisions(condition: string, decisions: readonly TaskDecision[]): string {
  if (decisions.length === 0) return condition.trim();
  return `${condition.trim()} Decisions taken after the task stopped, which win over any part above they contradict: ${decisions.map((decision) => decision.note).join(" ")}`;
}

export function fullGoal(condition: string, decisions: readonly TaskDecision[]): string {
  return withEvidenceRules(withDecisions(condition, decisions));
}

export function goalRoom(condition: string | null, decisions: readonly TaskDecision[]): number {
  return GOAL_CONDITION_LIMIT - fullGoal(condition ?? "", decisions).length + (condition?.trim().length ?? 0);
}

export function maxGoalLength(): number {
  return GOAL_CONDITION_LIMIT - withEvidenceRules("").length;
}

const THRESHOLD_PATTERN = /\d+(?:[.,]\d+)?\s*%|\d+\s*\/\s*\d+|(?:at least|at most|no more than|more than|less than|fewer than|under|over|>=|<=|≥|≤|>|<)\s*\d+(?:[.,]\d+)?/gi;

function thresholdsIn(text: string): string[] {
  return (text.match(THRESHOLD_PATTERN) ?? []).map((threshold) => threshold.toLowerCase().replace(/\s+/g, ""));
}

export function keepsEveryThreshold(before: string, after: string): boolean {
  const kept = new Set(thresholdsIn(after));
  return thresholdsIn(before).every((threshold) => kept.has(threshold));
}

const UNPROVABLE_EVIDENCE: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bgit\s+(?:diff|log|show|status|rev-parse|blame|stash|checkout|restore|reset|ls-files|cat-file)\b/i, "a git command (the developer cannot run git; describe the end state of the files instead)"],
  [/\bexit(?:s|ed)?\s+(?:with\s+)?(?:code\s+|status\s+)?0\b|\bexit\s+(?:code|status)\b|\$\?/i, "an exit code (a command that succeeds prints none; ask for its summary line)"],
  [/\b(?:full|whole|entire)\s+(?:test\s+)?suite\b|\bthe\s+full\s+`?[^`\n]{0,40}pytest\b|\ball\s+(?:the\s+)?(?:existing\s+)?tests\s+in\s+the\s+repo/i, "the whole test suite (Agent Fleet runs the repository's gates itself; leave them out of the goal)"],
  [/\b(?:paste|show|report|include)\s+(?:the\s+)?(?:full|whole|complete|entire)\s+output\b|\bthe\s+output\s+of\s+`/i, "the full output pasted (ask for the summary line)"],
];

export function unprovableEvidenceIn(condition: string): string[] {
  return UNPROVABLE_EVIDENCE.filter(([pattern]) => pattern.test(condition)).map(([, label]) => label);
}
