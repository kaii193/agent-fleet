import type { TaskDecision } from "@agent-fleet/shared";

export const GOAL_CONDITION_LIMIT = 4000;
export const MAX_DECISION_LENGTH = 600;

const GOAL_EVIDENCE_RULES =
  "How to judge this goal, whoever wrote it: count only what this session can show, through the developer's allowed commands and by reading files. The developer cannot run git or tools outside its allowed commands, its successful commands print no exit code, and it has no real services. A part of the goal that needs git history or a diff, an exit code, the full output pasted, a tool the developer may not run, or a real environment is judged by reading the code and the summary lines instead, and never alone makes the goal not met. A real model that one of the allowed commands calls, such as an eval script, is not a real environment: its summary lines count, and a threshold they miss makes the goal not met. The repository's gates and acceptance commands are run by Agent Fleet itself, not by this session: they never decide this goal, and nothing the goal and its decisions do not ask for makes it not met. A developer that ends with `Goal: blocked —` and quotes the error, the refused command or the contradicting criteria has finished: let it stop.";

export function withEvidenceRules(condition: string): string {
  return `${condition.trim()} (${GOAL_EVIDENCE_RULES})`;
}

// The planner's decisions shape the plan and its criteria before any work starts, and the
// developer gets them in its instructions; only decisions taken after the task stopped (by a person
// or the Task Rescue Worker) change what the goal checks, so only those go into /goal's limited text.
export function goalDecisionsOf(decisions: readonly TaskDecision[]): TaskDecision[] {
  return decisions.filter((decision) => decision.by !== "planner");
}

export function withDecisions(condition: string, decisions: readonly TaskDecision[]): string {
  const overriding = goalDecisionsOf(decisions);
  if (overriding.length === 0) return condition.trim();
  return `${condition.trim()} Decisions taken after the task stopped, which win over any part above they contradict: ${overriding.map((decision) => decision.note).join(" ")}`;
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

const FORBIDDEN_RUN_PATTERN = /\b(?:never|do not|don't|must not)\s+run\s+`?([^`.;\n]+?)`?\s*(?=[.;\n]|$)/gi;
const MIN_FORBIDDEN_PHRASE_LENGTH = 3;
const MEASURED_SCRIPT_PATTERN = /(?:python[\w.]*|node|tsx|bash|sh)\s+(?:-m\s+)?((?:eval|scripts)[/.][\w./-]+)/g;

export function contradictedCommands(condition: string, commands: readonly string[]): string[] {
  const forbidden = [...condition.matchAll(FORBIDDEN_RUN_PATTERN)].map((match) => match[1]?.trim() ?? "").filter((phrase) => phrase.length >= MIN_FORBIDDEN_PHRASE_LENGTH);
  return commands.filter((command) => forbidden.some((phrase) => command.includes(phrase)));
}

function scriptForms(script: string): string[] {
  const module = script.replace(/\.(?:py|mjs|js|ts|sh)$/, "").replace(/\//g, ".");
  return [script, module, `${module.replace(/\./g, "/")}.py`];
}

export function unacceptedScripts(condition: string, acceptance: readonly string[]): string[] {
  const scripts = [...new Set([...condition.matchAll(MEASURED_SCRIPT_PATTERN)].map((match) => match[1]?.replace(/\.+$/, "") ?? "").filter(Boolean))];
  return scripts.filter((script) => !acceptance.some((command) => scriptForms(script).some((form) => command.includes(form))));
}

const FEEDBACK_WORD_PATTERN = /[\p{L}\p{N}_]{3,}/gu;
const FEEDBACK_WORDS_LENGTH = 400;
const SAME_FEEDBACK_SIMILARITY = 0.55;

function feedbackWordsOf(feedback: string): Set<string> {
  const reasonStart = feedback.startsWith("[") ? feedback.indexOf("]: ") : -1;
  const reason = (reasonStart >= 0 ? feedback.slice(reasonStart + 3) : feedback).slice(0, FEEDBACK_WORDS_LENGTH).toLowerCase();
  return new Set(reason.match(FEEDBACK_WORD_PATTERN) ?? []);
}

// The goal checker words the same gap differently each round, so two rounds are "the same" when
// most of the words of their reasons are shared, not when the texts match.
export function isSameGoalFeedback(previous: string | null, next: string): boolean {
  if (!previous) return false;
  const before = feedbackWordsOf(previous);
  const after = feedbackWordsOf(next);
  if (before.size === 0 || after.size === 0) return false;
  const shared = [...after].filter((word) => before.has(word)).length;
  return shared / (before.size + after.size - shared) >= SAME_FEEDBACK_SIMILARITY;
}
