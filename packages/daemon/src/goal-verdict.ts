import type { FailureKind } from "@agent-fleet/shared";

export const GOAL_VERDICT_INSTRUCTION =
  "When you stop, end your final message with exactly one line: `Goal: met` if the goal condition holds and the evidence is shown in this session, or `Goal: not met — <reason>` if it does not or cannot hold. Never claim it is met without that evidence.";

// Two ways out that do not cost a round (docs/design/phase-3-finish-or-stop.md, 5.5 and 5.12).
export const BLOCKED_AND_QUESTIONS_INSTRUCTION = [
  "If the work cannot be done here at all, say so at once instead of trying again: end your final message with one line `Goal: blocked — environment: <the exact error, quoted>` (a service or key the work needs is missing or down), `Goal: blocked — permission: <the command you were not allowed to run>`, or `Goal: blocked — spec: <the criteria that contradict each other>`. Use it only with that evidence; a failure you can fix in the code is never blocked.",
  "If you had to choose something the task does not decide, keep going on your choice and add one line per choice: `Question: <the question> — assumed: <what you chose> — impact: low` for naming, wording or order, `— impact: high` when the choice changes behaviour or an API, or `— impact: owner` only when it decides what a customer pays, deletes or exposes stored data, or changes who may do something: the owner must confirm that one before the merge, so never use it for anything else. Never weaken a criterion or move it to a manual check to get past a question.",
].join("\n");

export type GoalVerdict = { isMet: true } | { isMet: false; reason: string };

export interface BlockedReport {
  kind: Extract<FailureKind, "environment" | "permission" | "spec">;
  reason: string;
}

export interface RaisedQuestion {
  question: string;
  assumed: string;
  impact: "low" | "high" | "owner";
}

const VERDICT_LINE_PATTERN = /^\s*\**goal:\s*(met|not met|blocked)\b\**\s*(?:[—–-]\s*)?(.*)$/gim;
const BLOCKED_REASON_PATTERN = /^(environment|permission|spec)\s*:\s*(.+)$/i;
const QUESTION_LINE_PATTERN = /^\s*[-*]?\s*\**question:\**\s*(.+?)\s+[—–-]+\s*assumed:\s*(.+?)\s+[—–-]+\s*impact:\s*(low|high|owner)\b/gim;

export function readGoalVerdict(finalMessage: string): GoalVerdict | null {
  const lines = [...finalMessage.matchAll(VERDICT_LINE_PATTERN)];
  const last = lines.at(-1);
  if (!last) return null;
  if (last[1]?.toLowerCase() === "met") return { isMet: true };
  return { isMet: false, reason: last[2]?.trim() || "The developer reported the goal as not met" };
}

export function readBlocked(finalMessage: string): BlockedReport | null {
  const last = [...finalMessage.matchAll(VERDICT_LINE_PATTERN)].at(-1);
  if (!last || last[1]?.toLowerCase() !== "blocked") return null;
  const match = BLOCKED_REASON_PATTERN.exec(last[2]?.trim() ?? "");
  if (!match?.[1] || !match[2]) return null;
  return { kind: match[1].toLowerCase() as BlockedReport["kind"], reason: match[2].trim() };
}

export function readQuestions(finalMessage: string): RaisedQuestion[] {
  return [...finalMessage.matchAll(QUESTION_LINE_PATTERN)].flatMap((match) =>
    match[1] && match[2] && match[3] ? [{ question: match[1].trim(), assumed: match[2].trim(), impact: match[3].toLowerCase() as RaisedQuestion["impact"] }] : [],
  );
}
