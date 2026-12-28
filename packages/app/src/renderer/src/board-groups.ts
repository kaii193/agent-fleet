import type { Task, TaskPriority } from "@agent-fleet/shared";
import { openPullRequestsOf, type OpenPullRequest, type PullRequestData } from "./board-pull-requests";
import { isArchived } from "./task-archive";

export type ColumnKey = "needs-you" | "waiting" | "working" | "finished";
export type GroupKey = "decide" | "rescue-gave-up" | "setup" | "pull-request" | "queued" | "waiting-fix" | "on-hold" | "planning" | "developing" | "checking" | "reviewing" | "retrying" | "waiting-merge" | "done" | "rejected" | "not-needed" | "archived";
export type GroupOrder = "priority" | "recent";

export interface BoardGroup {
  key: GroupKey;
  title: string;
  order: GroupOrder;
  hint?: string;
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
  pullRequests?: PullRequestData | undefined;
}

export const BOARD_COLUMNS: readonly BoardColumn[] = [
  {
    key: "needs-you",
    title: "Needs you",
    emptyText: "Nothing needs you",
    groups: [
      { key: "decide", title: "Decide or approve", order: "recent" },
      { key: "rescue-gave-up", title: "Rescue gave up", order: "recent" },
      { key: "setup", title: "Waiting for setup", order: "recent" },
      { key: "pull-request", title: "Pull request needs you", order: "recent" },
    ],
  },
  {
    key: "waiting",
    title: "Waiting",
    emptyText: "Nothing is waiting",
    groups: [
      { key: "waiting-fix", title: "Waiting for fix", order: "recent", hint: "Agent Fleet is fixing these pull requests. You do not have to do anything." },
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

const NEEDS_YOU_GROUPS: ReadonlySet<GroupKey> = new Set(BOARD_COLUMNS.filter((column) => column.key === "needs-you").flatMap((column) => column.groups.map((group) => group.key)));

export function isNeedsYouGroup(group: GroupKey): boolean {
  return NEEDS_YOU_GROUPS.has(group);
}

const PRIORITY_RANK: Record<TaskPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function isHandledByAgentFleet(task: Task, rescuerActs: boolean): boolean {
  if (task.isStoppedByPerson || task.needsPerson !== null) return false;
  return task.isRetryable || (rescuerActs && task.steps.length > 0);
}

function finishedGroupOf(task: Task, context: BoardContext): GroupKey {
  if (isArchived(task, context.tasksById, context.now)) return "archived";
  return task.landings.some((landing) => landing.state === "open") ? openPullRequestGroupOf(task, context) : "done";
}

function landingGroupOf(task: Task, context: BoardContext): GroupKey {
  return task.landings.some((landing) => landing.state === "open" && landing.autoMerge) ? openPullRequestGroupOf(task, context) : "reviewing";
}

export function pullRequestsOf(task: Task, context: BoardContext): OpenPullRequest[] {
  return context.pullRequests ? openPullRequestsOf(task, context.pullRequests, context.rescuerActs) : [];
}

function openPullRequestGroupOf(task: Task, context: BoardContext): GroupKey {
  const mostUrgent = pullRequestsOf(task, context)[0]?.standing.kind;
  if (mostUrgent === "setup") return "setup";
  if (mostUrgent === "fixing") return "waiting-fix";
  return mostUrgent === "needs-person" ? "pull-request" : "waiting-merge";
}

// A fix task the PR Reviewer Worker wrote, while intake checks it or the worker writes it again:
// no agent works on it yet, and no person has to.
function isFixBeingPrepared(task: Task, { pullRequests }: BoardContext): boolean {
  const review = pullRequests?.reviewsByUrl.get(task.fixesPullRequest?.url ?? "");
  const fixTaskIds = review?.fixTaskIds ?? [];
  if (!fixTaskIds.includes(task.id)) return false;
  if (task.stage === "failed") return review?.pendingFix === "rewrite" && fixTaskIds.at(-1) === task.id && task.stopKind === "not-ready";
  return task.stage === "checking" || (!task.isChecked && (task.stage === "backlog" || (task.stage === "on-hold" && task.checkRunId !== null)));
}

export function groupKeyOf(task: Task, context: BoardContext): GroupKey {
  if (isFixBeingPrepared(task, context)) return "waiting-fix";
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
      return landingGroupOf(task, context);
    case "done":
      return finishedGroupOf(task, context);
    case "failed":
      if (task.rescueGaveUp) return "rescue-gave-up";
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
