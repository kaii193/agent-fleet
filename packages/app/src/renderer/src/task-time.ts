import type { Run, Task } from "@agent-fleet/shared";

export type TimeRange = "all" | "today" | "week" | "custom";

export interface CustomRange {
  from: string;
  to: string;
}

export const TIME_RANGE_LABELS: Record<TimeRange, string> = {
  all: "Any time",
  today: "Active today",
  week: "Active this week",
  custom: "Active between…",
};

const DAYS_SINCE_MONDAY = [6, 0, 1, 2, 3, 4, 5];
const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function startOfDay(isoDate: string): number | null {
  const match = DATE_INPUT_PATTERN.exec(isoDate);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
}

export function toDateInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function rangeBounds(range: TimeRange, now: Date, custom: CustomRange): { start: number; end: number } | null {
  if (range === "all") return null;
  if (range === "custom") {
    const start = startOfDay(custom.from) ?? Number.NEGATIVE_INFINITY;
    const lastDay = startOfDay(custom.to);
    const end = lastDay === null ? Number.POSITIVE_INFINITY : new Date(lastDay).setDate(new Date(lastDay).getDate() + 1);
    return { start, end };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (range === "week") start.setDate(start.getDate() - (DAYS_SINCE_MONDAY[start.getDay()] ?? 0));
  return { start: start.getTime(), end: Number.POSITIVE_INFINITY };
}

export function activityTimesOf(task: Task, runs: readonly Run[]): number[] {
  const runTimes = runs.filter((run) => run.taskId === task.id).flatMap((run) => [run.createdAt, run.startedAt, run.finishedAt].filter((time): time is string => time !== null).map(Date.parse));
  return [Date.parse(task.createdAt), Date.parse(task.updatedAt), ...runTimes];
}

export function filterByTime(tasks: readonly Task[], runs: readonly Run[], range: TimeRange, now: Date, custom: CustomRange): Task[] {
  const bounds = rangeBounds(range, now, custom);
  if (!bounds) return [...tasks];
  return tasks.filter((task) => activityTimesOf(task, runs).some((time) => time >= bounds.start && time < bounds.end));
}
