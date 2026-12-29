import type { Task, TaskCardKind, TaskCardNote, TaskCardSummary } from "@agent-fleet/shared";
import { cardNoteOf, gapCardTodoOf, gapReasonsText, groupSetupTodos, handoverGapsShownOf, isCardText, isManualCriterionTodo, isSameCardNote, isSuspectTodo, MAX_CARD_NOTE_ITEMS, mergeReasonsShownOf, personTodoText, setupCountText, suspectSummaryOf, type CardSentences } from "@agent-fleet/shared";
import { blockedCardOf } from "./blocked-dependency";
import { groupKeyOf, pullRequestsOf, type BoardContext } from "./board-groups";
import { setupTargetsOf } from "./board-pull-requests";

export interface NeedsYouCard extends CardSentences {
  note: TaskCardNote | null;
}

type TemplateKind = Exclude<TaskCardKind, "setup"> | "refused";

const CONFIRM_FILES = "Xem các file đó rồi xác nhận.";
const OPEN_EACH_WORK = "Mở task xem từng việc rồi xác nhận.";
const OPEN_AND_EDIT = "Mở task xem lý do rồi sửa task.";
const PLAN_APPROVAL: CardSentences = { what: "Plan đã viết xong.", todo: "Đọc plan rồi duyệt hoặc yêu cầu sửa." };
const RESULT_APPROVAL: CardSentences = { what: "Kết quả đã kiểm xong.", todo: "Xem kết quả rồi duyệt hoặc từ chối." };
const ONE_WORK_TEMPLATE: CardSentences = { what: "PR chờ bạn làm một việc trước khi merge.", todo: "Mở task xem việc đó rồi xác nhận." };
const FIX_TASK_WAITS: CardSentences = { what: "Task sửa PR đang chờ bạn.", todo: "Mở task sửa đó để trả lời." };
const WAITING_FIX_STAGES: ReadonlySet<Task["stage"]> = new Set(["needs-input", "awaiting-approval", "on-hold"]);
const TEMPLATES: Record<TemplateKind, CardSentences> = {
  "pull-request": { what: "PR này không tự merge được.", todo: "Mở PR xem lý do, rồi sửa hoặc merge." },
  refused: { what: "Task chưa đủ điều kiện để chạy.", todo: OPEN_AND_EDIT },
  rescue: { what: "Rescue đã bỏ task này.", todo: "Mở task xem lý do rồi chọn cách làm." },
  "needs-input": { what: "Task còn thiếu thông tin.", todo: "Bổ sung task rồi gửi lại." },
  stopped: { what: "Task đã dừng và chờ bạn quyết.", todo: "Mở task xem lý do rồi trả lời." },
};

function firstUsable(candidates: readonly (CardSentences | null)[], template: CardSentences): CardSentences {
  return candidates.find((candidate) => candidate !== null && isCardText(candidate)) ?? template;
}

function summaryFor(task: Task, note: TaskCardNote | null): TaskCardSummary | null {
  return note && task.cardSummary && isSameCardNote(task.cardSummary.note, note) ? task.cardSummary : null;
}

function summarizedCard(task: Task, kind: Exclude<TaskCardKind, "setup">, items: readonly (string | null)[]): NeedsYouCard {
  const note = cardNoteOf(kind, items.flatMap((item) => item ?? []));
  const { what, todo } = firstUsable([summaryFor(task, note)], TEMPLATES[kind]);
  return { what, todo, note };
}

function sentenceOf(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function withOthers(first: string, otherCount: number): string {
  return otherCount > 0 ? `${first} và ${otherCount} lý do khác` : first;
}

function suspectCard(suspects: readonly string[]): CardSentences {
  return firstUsable([{ what: `${suspectSummaryOf(suspects)}.`, todo: CONFIRM_FILES }], { what: `PR có ${suspects.length} file cần bạn xem kỹ.`, todo: CONFIRM_FILES });
}

function manualCard(count: number): CardSentences {
  return { what: `${count} tiêu chí cần bạn kiểm tay.`, todo: "Kiểm từng tiêu chí rồi xác nhận." };
}

function setupCardOf(task: Task, board: BoardContext): NeedsYouCard {
  const todos = setupTargetsOf(pullRequestsOf(task, board)).flatMap(({ items }) => items.map(personTodoText));
  const suspects = todos.filter(isSuspectTodo);
  const manualCount = todos.filter(isManualCriterionTodo).length;
  const others = todos.filter((todo) => !isSuspectTodo(todo) && !isManualCriterionTodo(todo));
  const note = cardNoteOf("setup", others);
  const summary = summaryFor(task, note);
  const isWholeInNote = others.length <= MAX_CARD_NOTE_ITEMS;
  const groups = summary && isWholeInNote ? summary.groups : groupSetupTodos(others);
  const count = groups.length + Number(manualCount > 0) + Number(suspects.length > 0);
  if (others.length === 0 && count === 1) return { ...(suspects.length > 0 ? suspectCard(suspects) : manualCard(manualCount)), note };
  if (count <= 1) return { ...firstUsable([summary], ONE_WORK_TEMPLATE), note };
  const what = setupCountText(count);
  const firstTodo = others.length === 0 ? `Kiểm tay ${manualCount} tiêu chí trước.` : (summary?.todo ?? null);
  return { ...firstUsable([firstTodo === null ? null : { what, todo: firstTodo }], { what, todo: OPEN_EACH_WORK }), note };
}

function isFixTaskWaiting(url: string, board: BoardContext): boolean {
  return (board.pullRequests?.fixTasksByUrl.get(url) ?? []).some(({ stage }) => WAITING_FIX_STAGES.has(stage));
}

function pullRequestCardOf(task: Task, board: BoardContext): NeedsYouCard {
  const pullRequest = pullRequestsOf(task, board)[0];
  if (pullRequest && isFixTaskWaiting(pullRequest.url, board)) return { ...FIX_TASK_WAITS, note: null };
  const standing = pullRequest?.standing;
  const [first, ...others] = mergeReasonsShownOf(standing?.reasons ?? []) ?? [];
  if (first === undefined) return summarizedCard(task, "pull-request", [standing?.action ?? null]);
  const todo = "Xem PR rồi merge.";
  const candidates = [
    { what: `${withOthers(first, others.length)}.`, todo },
    { what: `PR có ${others.length + 1} lý do cần bạn xem.`, todo },
  ];
  return { ...firstUsable(candidates, TEMPLATES["pull-request"]), note: null };
}

function refusedCardOf(task: Task): NeedsYouCard | null {
  const gaps = handoverGapsShownOf(task);
  const [first] = gaps;
  if (!first) return null;
  const todo = gapCardTodoOf(first.code);
  const reasonCount = new Set(gaps.map(({ reason }) => reason)).size;
  const reason = withOthers(first.reason, reasonCount - 1);
  const candidates = [
    ...(reasonCount === 1 ? [] : [{ what: `Task bị từ chối: ${gapReasonsText(gaps)}.`, todo: OPEN_AND_EDIT }]),
    { what: `Task bị từ chối: ${reason}.`, todo },
    { what: `Bị từ chối: ${reason}.`, todo },
    { what: sentenceOf(reason), todo },
    ...(reasonCount === 1 ? [] : [{ what: `Task bị từ chối vì ${reasonCount} lý do.`, todo: OPEN_AND_EDIT }]),
  ];
  return { ...firstUsable(candidates, TEMPLATES.refused), note: null };
}

function decisionCardOf(task: Task, board: BoardContext): NeedsYouCard {
  const blocked = blockedCardOf(task, board.tasksById);
  if (blocked) return { ...blocked, note: null };
  if (task.stage === "awaiting-approval") return { ...(task.steps[task.stepIndex]?.role === "plan" ? PLAN_APPROVAL : RESULT_APPROVAL), note: null };
  if (task.stage === "needs-input") return summarizedCard(task, "needs-input", [task.readinessNote]);
  return refusedCardOf(task) ?? summarizedCard(task, "stopped", [task.needsPerson || task.failureReason]);
}

export function needsYouCardOf(task: Task, board: BoardContext): NeedsYouCard | null {
  switch (groupKeyOf(task, board)) {
    case "setup":
      return setupCardOf(task, board);
    case "pull-request":
      return pullRequestCardOf(task, board);
    case "rescue-gave-up":
      return summarizedCard(task, "rescue", [task.rescueGaveUp?.rootCause ?? null, task.rescueGaveUp?.needed ?? null]);
    case "decide":
      return decisionCardOf(task, board);
    case "agents-stuck":
      return task.stage === "failed" ? decisionCardOf(task, board) : pullRequestCardOf(task, board);
    default:
      return null;
  }
}

export function missingCardNoteOf(task: Task, { note }: NeedsYouCard): TaskCardNote | null {
  return summaryFor(task, note) ? null : note;
}
