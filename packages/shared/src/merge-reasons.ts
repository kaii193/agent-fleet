import { personTodoText } from "./person-todo.ts";

export type MergeReasonCode = "no-criteria" | "not-reviewed" | "not-rerun" | "manual" | "code-unreviewed" | "suspect-changes";

export interface MergeReason {
  code: MergeReasonCode;
  text: string;
}

export type SuspectKind = "test" | "config" | "acceptance" | "mock";
export type SuspectVerb = "changed" | "deleted" | "added";

export interface SuspectChange {
  repository: string;
  path: string;
  kind: SuspectKind;
  verb: SuspectVerb;
}

const SUSPECT_TODO_START = "Xem thay đổi này trước khi merge, vì nó có thể làm check xanh mà sản phẩm không chạy: ";
const SUSPECT_LINE_PATTERN = /^([^`]+): `([^`]+)` \((.+)\)$/;
const MANUAL_TODO_START = 'Kiểm tay tiêu chí "';
const PERSON_MERGES = "Cần bạn xem rồi merge";
const KIND_WORDS: ReadonlyArray<readonly [string, SuspectKind]> = [
  ["CI or test config", "config"],
  ["existing test", "test"],
  ["run by the task's acceptance command", "acceptance"],
  ["mock, fake or stub", "mock"],
];
const KIND_NAMES: Record<SuspectKind, string> = {
  test: "file test cũ",
  config: "file cấu hình CI hoặc test",
  acceptance: "file do lệnh nghiệm thu chạy",
  mock: "file giả lập ngoài phần test",
};
const VERB_NAMES: Record<SuspectVerb, string> = { changed: "sửa", deleted: "xoá", added: "thêm" };

export function suspectTodoOf(line: string): string {
  return `${SUSPECT_TODO_START}${line}`;
}

function verbOf(kind: SuspectKind, description: string): SuspectVerb {
  if (kind === "mock") return "added";
  return /\bdeleted\b/.test(description) ? "deleted" : "changed";
}

export function readSuspectChange(line: string): SuspectChange | null {
  const todo = personTodoText(line);
  const text = todo.startsWith(SUSPECT_TODO_START) ? todo.slice(SUSPECT_TODO_START.length) : todo;
  const [, repository = "", path = "", description = ""] = SUSPECT_LINE_PATTERN.exec(text.trim()) ?? [];
  const kind = KIND_WORDS.find(([words]) => description.startsWith(words))?.[1];
  return kind ? { repository, path, kind, verb: verbOf(kind, description) } : null;
}

export function suspectActionOf({ kind, verb }: SuspectChange): string {
  return `${VERB_NAMES[verb]} ${KIND_NAMES[kind]}`;
}

export function suspectSummaryOf(lines: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const change = readSuspectChange(line);
    const key = change ? `${VERB_NAMES[change.verb]} # ${KIND_NAMES[change.kind]}` : "có # thay đổi cần xem kỹ";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return `PR ${[...counts].map(([words, count]) => words.replace("#", String(count))).join(", ")}`;
}

export function mergeReasonLinesOf(reasons: readonly MergeReason[]): string[] {
  return [...reasons.map((reason) => reason.text), PERSON_MERGES];
}

export function mergeReasonsShownOf(reasons: readonly string[]): string[] | null {
  return reasons.length > 1 && reasons.at(-1) === PERSON_MERGES ? reasons.slice(0, -1) : null;
}

export function mergeReasonsText(reasons: readonly MergeReason[]): string {
  return mergeReasonLinesOf(reasons).join(" · ");
}

export function isSuspectTodo(todo: string): boolean {
  return todo.startsWith(SUSPECT_TODO_START) && readSuspectChange(todo) !== null;
}

export function isManualCriterionTodo(todo: string): boolean {
  return todo.normalize("NFC").startsWith(MANUAL_TODO_START);
}

export function shortSetupTextsOf(todos: readonly string[]): string[] {
  const suspects = todos.filter(isSuspectTodo);
  const manualCount = todos.filter(isManualCriterionTodo).length;
  return [
    ...todos.filter((todo) => !isSuspectTodo(todo) && !isManualCriterionTodo(todo)),
    ...(manualCount > 0 ? [`${manualCount} tiêu chí cần bạn kiểm tay`] : []),
    ...(suspects.length > 0 ? [suspectSummaryOf(suspects)] : []),
  ];
}
