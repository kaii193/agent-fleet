export const GOAL_VERDICT_INSTRUCTION =
  "When you stop, end your final message with exactly one line: `Goal: met` if the goal condition holds and the evidence is shown in this session, or `Goal: not met — <reason>` if it does not or cannot hold. Never claim it is met without that evidence.";

export type GoalVerdict = { isMet: true } | { isMet: false; reason: string };

const VERDICT_LINE_PATTERN = /^\s*\**goal:\s*(met|not met)\b\**\s*(?:[—–-]\s*)?(.*)$/gim;

export function readGoalVerdict(finalMessage: string): GoalVerdict | null {
  const lines = [...finalMessage.matchAll(VERDICT_LINE_PATTERN)];
  const last = lines.at(-1);
  if (!last) return null;
  if (last[1]?.toLowerCase() === "met") return { isMet: true };
  return { isMet: false, reason: last[2]?.trim() || "The developer reported the goal as not met" };
}
