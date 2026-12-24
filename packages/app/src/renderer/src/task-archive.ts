import type { Task } from "@agent-fleet/shared";
import { isDoneElsewhere } from "@agent-fleet/shared";

const ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

function isFinishedParent(parent: Task | undefined): boolean {
  return parent !== undefined && (parent.stage === "done" || isDoneElsewhere(parent));
}

export function isArchived(task: Task, tasksById: ReadonlyMap<string, Task>, now: Date): boolean {
  if (task.stage !== "done") return false;
  if (task.archivedAt) return true;
  if (task.parentId && isFinishedParent(tasksById.get(task.parentId))) return true;
  if (task.landings.some((landing) => landing.state === "open")) return false;
  return now.getTime() - Date.parse(task.updatedAt) >= ARCHIVE_AFTER_MS;
}

export function splitArchived(tasks: readonly Task[], allTasks: readonly Task[], now: Date): { active: Task[]; archived: Task[] } {
  const tasksById = new Map(allTasks.map((task) => [task.id, task]));
  const active: Task[] = [];
  const archived: Task[] = [];
  for (const task of tasks) (isArchived(task, tasksById, now) ? archived : active).push(task);
  return { active, archived };
}
