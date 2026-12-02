import type { Task, TaskPriority, TaskRisk } from "@agent-fleet/shared";

export const ACTIVE_TASK_STAGES: ReadonlySet<Task["stage"]> = new Set(["checking", "planning", "developing", "reviewing"]);
const PRIORITY_ORDER: Record<TaskPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export interface ReadinessVerdict {
  isReady: boolean;
  risk: TaskRisk | null;
  reasons: string;
  commitTitle: string | null;
}

const READINESS_PATTERN = /^\s*\**readiness:\s*(ready|needs-input)\b/im;
const RISK_PATTERN = /^\s*\**risk:\s*(low|medium|high)\b/im;
const REASONS_PATTERN = /^\s*\**reasons:\**\s*(.+)$/im;
const COMMIT_PATTERN = /^\s*\**commit:\**\s*`?([a-z]+(?:\([a-z0-9-]+\))?!?: .+?)`?\s*$/im;
const MAX_COMMIT_TITLE_LENGTH = 100;
const RISKS: Record<string, TaskRisk> = { low: "low", medium: "medium", high: "high" };

export function readReadinessVerdict(finalMessage: string): ReadinessVerdict | null {
  const readiness = READINESS_PATTERN.exec(finalMessage)?.[1]?.toLowerCase();
  if (!readiness) return null;
  const risk = RISKS[RISK_PATTERN.exec(finalMessage)?.[1]?.toLowerCase() ?? ""] ?? null;
  const reasons = REASONS_PATTERN.exec(finalMessage)?.[1]?.trim() ?? "";
  const commitTitle = COMMIT_PATTERN.exec(finalMessage)?.[1]?.trim().slice(0, MAX_COMMIT_TITLE_LENGTH) ?? null;
  return { isReady: readiness === "ready", risk, reasons, commitTitle };
}

export function pickTasksToStart(tasks: readonly Task[], capacity: number): Task[] {
  if (capacity <= 0) return [];
  const heldFeatureIds = new Set(tasks.filter((task) => task.integrationBranch && task.isHeld).map((task) => task.id));
  const doneIds = new Set(tasks.filter((task) => task.stage === "done" && task.landings.every((landing) => landing.state === "merged" || landing.state === "local")).map((task) => task.id));
  return tasks
    .filter((task) => task.stage === "backlog" && task.dependsOn.every((dependencyId) => doneIds.has(dependencyId)))
    .filter((task) => !task.integrationBranch || task.dependsOn.length > 0)
    .filter((task) => !task.parentId || !heldFeatureIds.has(task.parentId))
    .sort((left, right) => PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority] || left.createdAt.localeCompare(right.createdAt))
    .slice(0, capacity);
}

export function countActiveTasks(tasks: readonly Task[]): number {
  return tasks.filter((task) => ACTIVE_TASK_STAGES.has(task.stage)).length;
}
