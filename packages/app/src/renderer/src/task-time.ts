import type { Run, Task } from "@agent-fleet/shared";

export type TimeRange = "all" | "today" | "week";

export const TIME_RANGE_LABELS: Record<TimeRange, string> = {
  all: "Any time",
  today: "Active today",
  week: "Active this week",
};

const DAYS_SINCE_MONDAY = [6, 0, 1, 2, 3, 4, 5];

export function rangeStart(range: TimeRange, now: Date): number | null {
  if (range === "all") return null;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (range === "week") start.setDate(start.getDate() - (DAYS_SINCE_MONDAY[start.getDay()] ?? 0));
  return start.getTime();
}

export function lastActivityOf(task: Task, runs: readonly Run[]): number {
  const runTimes = runs.filter((run) => run.taskId === task.id).map((run) => Date.parse(run.finishedAt ?? run.startedAt ?? run.createdAt));
  return Math.max(Date.parse(task.createdAt), Date.parse(task.updatedAt), ...runTimes);
}

export function filterByTime(tasks: readonly Task[], runs: readonly Run[], range: TimeRange, now: Date): Task[] {
  const start = rangeStart(range, now);
  if (start === null) return [...tasks];
  return tasks.filter((task) => lastActivityOf(task, runs) >= start);
}
