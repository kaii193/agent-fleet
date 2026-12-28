import { cardLinesOf, cardTitleOf, MAX_CARD_LINES, neverFinishesForDependents, type CardSentences, type Task } from "@agent-fleet/shared";

const WAITING_STAGES: ReadonlySet<Task["stage"]> = new Set(["backlog", "on-hold"]);
const CHANGE_OR_DELETE = "Sửa phụ thuộc hoặc xoá task này.";

export function deadDependenciesOf(task: Task, tasksById: ReadonlyMap<string, Task>): Task[] {
  if (!WAITING_STAGES.has(task.stage)) return [];
  return task.dependsOn.flatMap((dependencyId) => tasksById.get(dependencyId) ?? []).filter(neverFinishesForDependents);
}

function reasonOf(dependency: Task): string {
  return dependency.stage === "rejected" ? "đã bị từ chối" : "đã bị đóng";
}

export function blockedCardOf(task: Task, tasksById: ReadonlyMap<string, Task>): CardSentences | null {
  const [first, ...others] = deadDependenciesOf(task, tasksById);
  if (!first) return null;
  const ending = `${reasonOf(first)}${others.length > 0 ? ` và ${others.length} task khác` : ""}.`;
  const cardWith = (name: string): CardSentences => ({ what: `Chờ “${name}” ${ending}`, todo: CHANGE_OR_DELETE });
  const letters = [...cardTitleOf(first.title)];
  let card = cardWith(letters.join(""));
  for (let kept = letters.length - 1; kept > 0 && cardLinesOf(card) > MAX_CARD_LINES; kept--) {
    card = cardWith(`${letters.slice(0, kept).join("").trimEnd()}…`);
  }
  return card;
}

export function blockedActionOf(task: Task, tasksById: ReadonlyMap<string, Task>): string | null {
  const dead = deadDependenciesOf(task, tasksById);
  if (dead.length === 0) return null;
  const listed = dead.map((dependency) => `“${cardTitleOf(dependency.title)}” ${reasonOf(dependency)}`).join(", ");
  return `Task này chờ ${listed}, nên sẽ không bao giờ tự chạy. Hãy sửa phụ thuộc (ví dụ nhờ Claude dùng update_task) hoặc xoá task này.`;
}
