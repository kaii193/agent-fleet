import { firstSentences, type Task } from "@agent-fleet/shared";

export const NEEDED_PATTERN = /^\s*\**Needed:\**\s*(.+)$/im;
export const SUMMARY_PATTERN = /^\s*\**Summary:\**\s*(.+)$/im;

const KIND_PREFIX_PATTERN = /^(code|conflict|environment|permission|spec|undiagnosed):\s*/i;
const NOTHING_NEEDED_PATTERN = /^nothing\b/i;
const MAX_CAUSE_SENTENCES = 2;
const MAX_CAUSE_LENGTH = 400;
const MAX_NEEDED_LENGTH = 600;
const NO_REASON_SAVED = "Task dừng mà không lưu lý do.";
const DEFAULT_NEEDED = "Chọn một cách: trả lời để agent biết hướng làm rồi chạy lại; sửa lại yêu cầu của task; hoặc đóng task nếu không cần nữa.";

export interface StopCauseInput {
  task: Pick<Task, "diagnosisNote" | "failureSummary" | "failureReason">;
  diagnosis: string | null;
  summarize: (reason: string) => Promise<string | null>;
}

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function diagnosisOfStop(task: StopCauseInput["task"], diagnosis: string | null): string | null {
  const isAboutThisStop = task.diagnosisNote !== null && (task.failureReason ?? "").includes(task.diagnosisNote);
  return isAboutThisStop ? diagnosis : null;
}

function quotedReason(reason: string): string {
  const firstLine = reason.split(/\r?\n/)[0] ?? "";
  const prefix = 'Task dừng với lý do đã lưu: "';
  return `${prefix}${shorten(firstLine.replace(KIND_PREFIX_PATTERN, "").trim(), MAX_CAUSE_LENGTH - prefix.length - 1)}"`;
}

function summaryOfDiagnosis(diagnosis: string | null): string | null {
  const summary = SUMMARY_PATTERN.exec(diagnosis ?? "")?.[1]?.trim();
  return summary ? shorten(firstSentences(summary, MAX_CAUSE_SENTENCES), MAX_CAUSE_LENGTH) : null;
}

export function diagnosisBehind(rootCause: string, task: StopCauseInput["task"], diagnosis: string | null): string | null {
  const isSourceOfRootCause = task.diagnosisNote !== null && summaryOfDiagnosis(diagnosis) === rootCause;
  return isSourceOfRootCause ? diagnosis : diagnosisOfStop(task, diagnosis);
}

export async function causeOfStop({ task, diagnosis, summarize }: StopCauseInput): Promise<string> {
  const diagnosed = summaryOfDiagnosis(diagnosisOfStop(task, diagnosis));
  if (diagnosed) return diagnosed;
  const saved = task.failureSummary?.trim();
  if (saved) return shorten(firstSentences(saved, MAX_CAUSE_SENTENCES), MAX_CAUSE_LENGTH);
  const reason = task.failureReason?.trim();
  if (!reason) return NO_REASON_SAVED;
  const summary = (await summarize(reason).catch(() => null))?.trim();
  return summary ? shorten(firstSentences(summary, MAX_CAUSE_SENTENCES), MAX_CAUSE_LENGTH) : quotedReason(reason);
}

export function neededFromPerson({ diagnosis, decision }: { diagnosis: string | null; decision: string | null }): string {
  const diagnosed = NEEDED_PATTERN.exec(diagnosis ?? "")?.[1]?.trim();
  const needed = decision?.trim() || (diagnosed && !NOTHING_NEEDED_PATTERN.test(diagnosed) ? diagnosed : DEFAULT_NEEDED);
  return shorten(needed, MAX_NEEDED_LENGTH);
}
