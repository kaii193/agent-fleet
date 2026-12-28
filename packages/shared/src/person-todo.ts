import { withoutBoldMarkers } from "./bold-markers.ts";

export type PersonTodoKind = "before-merge" | "after-merge" | "note";

export interface PersonTodo {
  kind: PersonTodoKind;
  isLabelled: boolean;
  text: string;
}

const CHECKBOX_PATTERN = /^\s*\[[ xX]\]\s+/;
const LABEL_PATTERN = /^\s*(\*{0,2})\s*`?\[(before|after|note)(?:[-\s]?(merge))?\]`?\s*:?\s*(\*{0,2})\s*:?\s*([\s\S]*)$/i;
const AFTER_MERGE_PATTERN = /\b(?:after (?:the )?merg(?:e|ing)|post-merge|once (?:it is )?merged|after (?:the )?deploy(?:ing|ment)?)\b|sau (?:khi )?(?:merge|deploy)|khi deploy/i;
const BULLET_PATTERN = /^\s*[-*•]\s+/;
const NOTHING_TO_DO_PATTERN = /^(?:không có(?: (?:gì|việc gì|việc nào))?|không|none|n\/a)\s*[.!…]*$/iu;
const PUNCTUATION_EXCEPT_MINUS_SIGN = /(?!-\d)[\p{P}`]/gu;

function kindOfLabel(word: string, hasMerge: boolean): PersonTodoKind | null {
  const lower = word.toLowerCase();
  if (lower === "note") return hasMerge ? null : "note";
  if (!hasMerge) return null;
  return lower === "before" ? "before-merge" : "after-merge";
}

function withoutCheckbox(raw: string): string {
  return raw.replace(CHECKBOX_PATTERN, "").trim();
}

export function readPersonTodo(raw: string): PersonTodo {
  const item = withoutCheckbox(raw);
  const match = LABEL_PATTERN.exec(item);
  const kind = match ? kindOfLabel(match[2] ?? "", Boolean(match[3])) : null;
  if (match && kind) {
    const [, beforeLabel = "", , , afterLabel = "", content = ""] = match;
    const isLabelBold = beforeLabel !== "" && afterLabel !== "";
    const contentMarker = isLabelBold ? "" : beforeLabel || afterLabel;
    return { kind, isLabelled: true, text: withoutBoldMarkers(`${contentMarker}${content.trim()}`) };
  }
  const text = withoutBoldMarkers(item);
  return { kind: AFTER_MERGE_PATTERN.test(text) ? "after-merge" : "before-merge", isLabelled: false, text };
}

export function personTodoText(raw: string): string {
  return readPersonTodo(raw).text;
}

// A line that only says there is nothing to do. The whole line must say so: "Không có khoá MAP_API_KEY
// trên staging" is real work.
export function isNothingToDo(raw: string): boolean {
  const text = personTodoText(raw.replace(BULLET_PATTERN, "")).normalize("NFC");
  return NOTHING_TO_DO_PATTERN.test(text.replace(/^[*_`(]+|[*_`)]+$/g, "").trim());
}

function canonicalTodo(raw: string): string {
  const { kind, isLabelled, text } = readPersonTodo(raw);
  return isLabelled ? `[${kind}] ${text}` : text;
}

function duplicateKeyOf(raw: string): string {
  const { text } = readPersonTodo(raw);
  const normalized = text.normalize("NFC").toLowerCase();
  return normalized.replace(PUNCTUATION_EXCEPT_MINUS_SIGN, " ").replace(/\s+/g, " ").trim() || normalized;
}

function blockingRankOf(raw: string): number {
  const { kind, isLabelled } = readPersonTodo(raw);
  if (kind === "before-merge") return isLabelled ? 3 : 2;
  return kind === "after-merge" ? 1 : 0;
}

export function mergePersonTodos(existing: readonly string[], added: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of [...existing, ...added]) {
    const todo = canonicalTodo(raw);
    if (!personTodoText(todo) || isNothingToDo(todo)) continue;
    const key = duplicateKeyOf(todo);
    const kept = byKey.get(key);
    if (kept === undefined || blockingRankOf(todo) > blockingRankOf(kept)) byKey.set(key, todo);
  }
  return [...byKey.values()];
}

export function personTodosOfKind(todos: readonly string[], kind: PersonTodoKind): string[] {
  return todos.filter((todo) => readPersonTodo(todo).kind === kind);
}

export function openSetupTodos(manualChecks: readonly string[], manualChecksDone: readonly string[]): string[] {
  return personTodosOfKind(manualChecks, "before-merge").filter((check) => !isNothingToDo(check) && (readPersonTodo(check).isLabelled || !manualChecksDone.includes(check)));
}
