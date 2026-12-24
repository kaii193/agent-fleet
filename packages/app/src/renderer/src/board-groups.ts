import type { Task, TaskPriority } from "@agent-fleet/shared";
import { isArchived } from "./task-archive";

export type ColumnKey = "needs-you" | "waiting" | "working" | "finished";
export type GroupKey = "decide" | "queued" | "on-hold" | "planning" | "developing" | "checking" | "reviewing" | "retrying" | "waiting-merge" | "done" | "rejected" | "not-needed" | "archived";
export type GroupOrder = "priority" | "recent";

export interface BoardGroup {
  key: GroupKey;
  title: string;
  order: GroupOrder;
  startsCollapsed?: boolean;
}

export interface BoardColumn {
  key: ColumnKey;
  title: string;
  emptyText: string;
  groups: readonly BoardGroup[];
}

export interface BoardContext {
  tasksById: ReadonlyMap<string, Task>;
  now: Date;
  rescuerActs: boolean;
}

export const BOARD_COLUMNS: readonly BoardColumn[] = [
  {
    key: "needs-you",
    title: "Needs you",
    emptyText: "Nothing needs you",
    groups: [{ key: "decide", title: "Decide or approve", order: "recent" }],
  },
  {
    key: "waiting",
    title: "Waiting",
    emptyText: "Nothing is waiting",
    groups: [
      { key: "queued", title: "Queued", order: "priority" },
      { key: "on-hold", title: "On hold", order: "priority" },
    ],
  },
  {
    key: "working",
    title: "Agents working",
    emptyText: "No agent has a task",
    groups: [
      { key: "planning", title: "Planning", order: "recent" },
      { key: "developing", title: "Developing", order: "recent" },
      { key: "checking", title: "Checking", order: "recent" },
      { key: "reviewing", title: "Reviewing", order: "recent" },
      { key: "retrying", title: "Retrying or waiting for rescue", order: "recent" },
    ],
  },
  {
    key: "finished",
    title: "Finished",
    emptyText: "Nothing finished yet",
    groups: [
      { key: "waiting-merge", title: "Waiting for merge", order: "recent" },
      { key: "done", title: "Done", order: "recent" },
      { key: "rejected", title: "Rejected", order: "recent", startsCollapsed: true },
      { key: "not-needed", title: "No longer needed", order: "recent", startsCollapsed: true },
      { key: "archived", title: "Archived", order: "recent", startsCollapsed: true },
    ],
  },
];

export const BOARD_GROUPS: readonly BoardGroup[] = BOARD_COLUMNS.flatMap((column) => column.groups);

const PRIORITY_RANK: Record<TaskPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function isHandledByAgentFleet(task: Task, rescuerActs: boolean): boolean {
  if (task.isStoppedByPerson || task.needsPerson !== null) return false;
  return task.isRetryable || (rescuerActs && task.steps.length > 0);
}

function finishedGroupOf(task: Task, context: BoardContext): GroupKey {
  if (isArchived(task, context.tasksById, context.now)) return "archived";
  return task.landings.some((landing) => landing.state === "open") ? "waiting-merge" : "done";
}

export function groupKeyOf(task: Task, context: BoardContext): GroupKey {
  switch (task.stage) {
    case "needs-input":
    case "awaiting-approval":
      return "decide";
    case "backlog":
    case "checking":
      return "queued";
    case "on-hold":
      return "on-hold";
    case "planning":
      return "planning";
    case "developing":
      return "developing";
    case "reviewing":
      return task.isChecking ? "checking" : "reviewing";
    case "landing":
      return "reviewing";
    case "done":
      return finishedGroupOf(task, context);
    case "failed":
      return isHandledByAgentFleet(task, context.rescuerActs) ? "retrying" : "decide";
    case "rejected":
      return "rejected";
    case "not-needed":
      return "not-needed";
  }
}

export function sortForGroup(tasks: readonly Task[], order: GroupOrder): Task[] {
  if (order === "recent") return [...tasks].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return [...tasks].sort((left, right) => PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] || left.createdAt.localeCompare(right.createdAt));
}
