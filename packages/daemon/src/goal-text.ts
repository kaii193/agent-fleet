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
