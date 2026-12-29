import type { Task, TaskPriority } from "@agent-fleet/shared";
import { areAgentsStuckOn, comingFixOf } from "@agent-fleet/shared";
import { deadDependenciesOf } from "./blocked-dependency";
import { openPullRequestsOf, type OpenPullRequest, type PullRequestData } from "./board-pull-requests";
import { isArchived } from "./task-archive";

export type ColumnKey = "needs-you" | "agents-stuck" | "waiting" | "working" | "finished";
export type GroupKey = "decide" | "rescue-gave-up" | "setup" | "pull-request" | "agents-stuck" | "queued" | "waiting-fix" | "on-hold" | "planning" | "developing" | "checking" | "reviewing" | "retrying" | "waiting-merge" | "done" | "rejected" | "not-needed" | "archived";
export type GroupOrder = "priority" | "recent";

export interface ColumnExplanation {
  meaning: string;
  action: string;
}

export interface BoardGroup {
  key: GroupKey;
  title: string;
  info: string;
  order: GroupOrder;
  hint?: string;
  startsCollapsed?: boolean;
}

export interface BoardColumn {
  key: ColumnKey;
  title: string;
  emptyText: string;
  info: ColumnExplanation;
  groups: readonly BoardGroup[];
  isHiddenWhenEmpty?: boolean;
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
    info: {
      meaning: "Những task đang dừng lại để chờ bạn.",
      action: "Cần bạn quyết hoặc làm: mở từng task để xem việc cần bạn.",
    },
    groups: [
      { key: "decide", title: "Decide or approve", info: "Task chờ bạn trả lời câu hỏi, duyệt, hoặc quyết định làm gì tiếp sau khi bị dừng hay khi task nó chờ đã bị từ chối hoặc đóng lại.", order: "recent" },
      { key: "rescue-gave-up", title: "Rescue gave up", info: "Task bị dừng, Agent Fleet đã xem lại nhưng không tự cứu được.", order: "recent" },
      { key: "setup", title: "Waiting for setup", info: "Agent đã làm xong phần của mình, còn chờ bạn chuẩn bị thứ chỉ người làm được rồi xác nhận.", order: "recent" },
      { key: "pull-request", title: "Pull request needs you", info: "Kết quả chưa thể tự đưa vào sản phẩm, cần bạn xem, sửa hoặc tự đưa vào.", order: "recent" },
    ],
  },
  {
    key: "agents-stuck",
    title: "Agent chưa sửa được",
    emptyText: "No task is stuck",
    isHiddenWhenEmpty: true,
    info: {
      meaning: "Những task và pull request mà agent đã thử hết lượt nhưng chưa sửa được lỗi kỹ thuật.",
      action: "Bạn không phải quyết gì. Muốn agent làm tiếp thì mở task, ghi thêm hướng dẫn hoặc bấm Resume.",
    },
    groups: [{ key: "agents-stuck", title: "Agent chưa sửa được", info: "Agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, phần đã làm vẫn được giữ.", order: "recent" }],
  },
  {
    key: "waiting",
    title: "Waiting",
    emptyText: "Nothing is waiting",
    info: {
      meaning: "Những task hiện không chạy: chưa bắt đầu, hoặc đang chờ để làm tiếp.",
      action: "Bạn không cần làm gì, task nào cần bạn sẽ tự chuyển sang cột Needs you.",
    },
    groups: [
      { key: "waiting-fix", title: "Waiting for fix", info: "Pull request đang được Agent Fleet tự sửa, sửa xong thì tự đi tiếp.", order: "recent", hint: "Agent Fleet is fixing these pull requests. You do not have to do anything." },
      { key: "queued", title: "Queued", info: "Task đang được xem trước, xếp hàng hoặc chờ task khác, tới lượt thì tự chạy.", order: "priority" },
      { key: "on-hold", title: "On hold", info: "Task đang được giữ lại, khi nào muốn làm thì bạn bấm Start.", order: "priority" },
    ],
  },
  {
    key: "working",
    title: "Agents working",
    emptyText: "No agent has a task",
    info: {
      meaning: "Những task Agent Fleet đang làm hoặc sẽ tự làm tiếp.",
      action: "Bạn không cần làm gì, các agent đang tự lo.",
    },
    groups: [
      { key: "planning", title: "Planning", info: "Agent đang đọc yêu cầu và lập kế hoạch.", order: "recent" },
      { key: "developing", title: "Developing", info: "Agent đang thực hiện phần việc chính.", order: "recent" },
      { key: "checking", title: "Checking", info: "Agent Fleet đang tự chạy các bước kiểm tra trên phần vừa làm.", order: "recent" },
      { key: "reviewing", title: "Reviewing", info: "Kết quả đang được soát lại hoặc đang được gửi đi.", order: "recent" },
      { key: "retrying", title: "Retrying or waiting for rescue", info: "Task gặp lỗi, Agent Fleet sẽ tự chạy lại hoặc tự tìm cách cứu.", order: "recent" },
    ],
  },
  {
    key: "finished",
    title: "Finished",
    emptyText: "Nothing finished yet",
    info: {
      meaning: "Những task đã làm xong hoặc đã đóng lại.",
      action: "Bạn không cần làm gì, khi nào cần bạn thì task tự chuyển sang cột Needs you.",
    },
    groups: [
      { key: "waiting-merge", title: "Waiting for merge", info: "Phần việc đã xong, đang chờ được tự động đưa vào sản phẩm.", order: "recent" },
      { key: "done", title: "Done", info: "Task đã xong, không còn gì phải chờ.", order: "recent" },
      { key: "rejected", title: "Rejected", info: "Task đã bị bạn từ chối nên không làm nữa.", order: "recent", startsCollapsed: true },
      { key: "not-needed", title: "No longer needed", info: "Task được đóng vì không còn cần làm, hoặc đã xong ở nơi khác.", order: "recent", startsCollapsed: true },
      { key: "archived", title: "Archived", info: "Task đã xong được cất đi cho gọn: do bạn cất, do cả nhóm việc đã xong, hoặc sau 7 ngày.", order: "recent", startsCollapsed: true },
    ],
  },
];

export const BOARD_GROUPS: readonly BoardGroup[] = BOARD_COLUMNS.flatMap((column) => column.groups);

const NEEDS_YOU_GROUPS: ReadonlySet<GroupKey> = new Set(BOARD_COLUMNS.filter((column) => column.key === "needs-you").flatMap((column) => column.groups.map((group) => group.key)));

export function isNeedsYouGroup(group: GroupKey): boolean {
  return NEEDS_YOU_GROUPS.has(group);
}

const FEATURE_GROUPS_SHOWN: ReadonlySet<GroupKey> = new Set(["decide", "rescue-gave-up", "setup", "pull-request", "agents-stuck", "waiting-fix", "waiting-merge"]);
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
  if (mostUrgent === "setup" || mostUrgent === "agents-stuck") return mostUrgent;
  if (mostUrgent === "fixing") return "waiting-fix";
  return mostUrgent === "needs-person" ? "pull-request" : "waiting-merge";
}

// A fix task the PR Reviewer Worker wrote, while intake checks it or the worker writes it again:
// no agent works on it yet, and no person has to.
function isFixBeingPrepared(task: Task, { pullRequests }: BoardContext): boolean {
  const review = pullRequests?.reviewsByUrl.get(task.fixesPullRequest?.url ?? "");
  const fixTaskIds = review?.fixTaskIds ?? [];
  if (!fixTaskIds.includes(task.id)) return false;
  if (task.stage === "failed") return comingFixOf(review ?? null, pullRequests?.worker ?? null) === "rewrite" && fixTaskIds.at(-1) === task.id && task.stopKind === "not-ready";
  return task.stage === "checking" || (!task.isChecked && (task.stage === "backlog" || (task.stage === "on-hold" && task.checkRunId !== null)));
}

export function groupKeyOf(task: Task, context: BoardContext): GroupKey {
  if (isFixBeingPrepared(task, context)) return "waiting-fix";
  switch (task.stage) {
    case "needs-input":
    case "awaiting-approval":
      return "decide";
    case "checking":
      return "queued";
    case "backlog":
      return deadDependenciesOf(task, context.tasksById).length > 0 ? "decide" : "queued";
    case "on-hold":
      return deadDependenciesOf(task, context.tasksById).length > 0 ? "decide" : "on-hold";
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
      if (areAgentsStuckOn(task)) return "agents-stuck";
      return isHandledByAgentFleet(task, context.rescuerActs) ? "retrying" : "decide";
    case "rejected":
      return "rejected";
    case "not-needed":
      return "not-needed";
  }
}

export function groupTasks(tasks: readonly Task[], board: BoardContext): ReadonlyMap<GroupKey, Task[]> {
  const byGroup = new Map<GroupKey, Task[]>();
  for (const task of tasks) {
    const key = groupKeyOf(task, board);
    if (task.integrationBranch && !FEATURE_GROUPS_SHOWN.has(key)) continue;
    byGroup.set(key, [...(byGroup.get(key) ?? []), task]);
  }
  return byGroup;
}

export function sortForGroup(tasks: readonly Task[], order: GroupOrder): Task[] {
  if (order === "recent") return [...tasks].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return [...tasks].sort((left, right) => PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] || left.createdAt.localeCompare(right.createdAt));
}
