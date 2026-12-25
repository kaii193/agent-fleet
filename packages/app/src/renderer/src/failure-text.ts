import type { FailureKind, Task } from "@agent-fleet/shared";

export interface FailureSummary {
  kind: string | null;
  headline: string;
  cause: string;
  needed: string | null;
}

const KIND_PREFIX_PATTERN = /^(code|conflict|environment|permission|spec|undiagnosed):\s*/i;
const NEEDED_PATTERN = /^\s*Needed:\s*(.+)$/im;
const NOISE_PATTERN = /^\s*(\(report:|Only a person can fix this|Gave up after)/i;
const CAUSE_LENGTH = 180;
const MAX_RETRIES = 3;
const MAX_PERSON_FIXABLE_RETRIES = 1;

export const FAILURE_KIND_LABELS: Record<FailureKind, string> = {
  code: "code still failing",
  conflict: "merge conflict",
  environment: "environment",
  permission: "needs a permission",
  spec: "task needs a decision",
};

export function maxRetriesOf(task: Task): number {
  return task.failureKind === "permission" || task.failureKind === "spec" ? MAX_PERSON_FIXABLE_RETRIES : MAX_RETRIES;
}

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
  const headline = first.replace(KIND_PREFIX_PATTERN, "").trim();
  return {
    kind,
    headline,
    cause: firstSentence(headline),
    needed: NEEDED_PATTERN.exec(reason)?.[1]?.trim() ?? null,
  };
}
