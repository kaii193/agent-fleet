import type { Task, TaskClosureReference } from "./domain.ts";
import { rejectionTextOf, rewritableRefusalOf } from "./handover-gaps.ts";
import { describeClosureReference, isDoneElsewhere } from "./task-closure.ts";

export interface FixTaskFacts {
  taskId: string;
  task: Task | undefined;
  rescuerActs: boolean;
}

export interface FixTaskStanding {
  isRunning: boolean;
  stop: string | null;
  // Why intake refused it, when writing it again could help.
  refusal?: string[];
  // Where a person says the problem was fixed instead.
  doneElsewhere?: TaskClosureReference;
}

const MOVING_STAGES: ReadonlySet<Task["stage"]> = new Set(["backlog", "checking", "planning", "developing", "reviewing", "landing"]);
const UNKNOWN_REASON = "task không ghi lý do, hãy mở task để xem";
const WAITS_FOR_PERSON = "task đang chờ bạn";

export function isTaskMoving(task: Task, rescuerActs: boolean): boolean {
  if (MOVING_STAGES.has(task.stage)) return true;
  if (task.stage === "on-hold") return task.checkRunId !== null;
  if (task.stage !== "failed" || task.isStoppedByPerson || task.needsPerson !== null || task.rescueGaveUp) return false;
  return task.isRetryable || (rescuerActs && task.steps.length > 0);
}

export function newestFixTaskOf(fixTasks: readonly Task[]): Task | undefined {
  return fixTasks.toSorted((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
}

function whyItEnded(task: Task | undefined): string | null {
  if (!task) return "task đã bị xoá";
  if (task.stage === "done") return null;
  if (isDoneElsewhere(task) && task.closure) return `lỗi đã được sửa ở ${describeClosureReference(task.closure.reference)}`;
  if (task.stage === "not-needed" && task.closure?.kind === "replaced") return "đã có task mới hơn sửa pull request này thay cho nó";
  if (task.stage === "not-needed") return "agent kết luận không có gì phải sửa";
  if (task.stage === "rejected") return "task đã bị từ chối";
  if (task.stage !== "failed") return task.needsPerson ?? WAITS_FOR_PERSON;
  return rejectionTextOf(task) ?? task.needsPerson ?? task.failureSummary ?? task.failureReason?.split("\n")[0] ?? UNKNOWN_REASON;
}

export function fixTaskStandingOf(facts: FixTaskFacts): FixTaskStanding {
  if (facts.task && isTaskMoving(facts.task, facts.rescuerActs)) return { isRunning: true, stop: null };
  const why = whyItEnded(facts.task);
  const refusal = facts.task ? rewritableRefusalOf(facts.task) : null;
  const doneElsewhere = facts.task && isDoneElsewhere(facts.task) ? facts.task.closure?.reference : undefined;
  return {
    isRunning: false,
    stop: why === null ? null : `Không agent nào đang sửa; task sửa ${facts.taskId.slice(0, 8)} đã dừng: ${why}`,
    ...(refusal ? { refusal } : {}),
    ...(doneElsewhere ? { doneElsewhere } : {}),
  };
}
