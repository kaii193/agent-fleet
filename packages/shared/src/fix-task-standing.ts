import type { Task } from "./domain.ts";
import { rejectionTextOf } from "./handover-gaps.ts";

export interface FixTaskFacts {
  taskId: string;
  task: Task | undefined;
  rescuerActs: boolean;
}

export interface FixTaskStanding {
  isRunning: boolean;
  stop: string | null;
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

function whyItEnded(task: Task | undefined): string | null {
  if (!task) return "task đã bị xoá";
  if (task.stage === "done") return null;
  if (task.stage === "not-needed") return "agent kết luận không có gì phải sửa";
  if (task.stage === "rejected") return "task đã bị từ chối";
  if (task.stage !== "failed") return task.needsPerson ?? WAITS_FOR_PERSON;
  return rejectionTextOf(task) ?? task.needsPerson ?? task.failureSummary ?? task.failureReason?.split("\n")[0] ?? UNKNOWN_REASON;
}

export function fixTaskStandingOf(facts: FixTaskFacts): FixTaskStanding {
  if (facts.task && isTaskMoving(facts.task, facts.rescuerActs)) return { isRunning: true, stop: null };
  const why = whyItEnded(facts.task);
  return { isRunning: false, stop: why === null ? null : `Không agent nào đang sửa; task sửa ${facts.taskId.slice(0, 8)} đã dừng: ${why}` };
}
