import type { Task } from "@agent-fleet/shared";

export interface FailureSummary {
  kind: string | null;
  cause: string;
  needed: string | null;
}

const KIND_PREFIX_PATTERN = /^(code|conflict|environment|permission|spec|undiagnosed):\s*/i;
const NEEDED_PATTERN = /^\s*Needed:\s*(.+)$/im;
const NOISE_PATTERN = /^\s*(\(report:|Only a person can fix this|Gave up after)/i;
const CAUSE_LENGTH = 180;

function firstSentence(text: string): string {
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.length <= CAUSE_LENGTH ? sentence : `${sentence.slice(0, CAUSE_LENGTH)}…`;
}

export function summarizeFailure(task: Task): FailureSummary | null {
  const reason = task.failureReason?.trim();
  if (!reason) return null;
  const lines = reason.split(/\r?\n/).filter((line) => line.trim() && !NOISE_PATTERN.test(line) && !NEEDED_PATTERN.test(line));
  const first = lines[0] ?? reason;
  const kind = task.failureKind ?? KIND_PREFIX_PATTERN.exec(first)?.[1]?.toLowerCase() ?? null;
  return {
    kind,
    cause: firstSentence(first.replace(KIND_PREFIX_PATTERN, "").trim()),
    needed: NEEDED_PATTERN.exec(reason)?.[1]?.trim() ?? null,
  };
}
