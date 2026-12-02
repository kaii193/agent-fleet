import type { Task } from "@agent-fleet/shared";

export interface FeatureProgress {
  merged: number;
  total: number;
}

export function subTasksOf(parent: Task, tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.parentId === parent.id);
}

export function featureProgress(parent: Task, tasks: readonly Task[]): FeatureProgress {
  const children = subTasksOf(parent, tasks);
  return { merged: children.filter((child) => child.stage === "done").length, total: children.length };
}

export function parentOf(task: Task, tasks: readonly Task[]): Task | undefined {
  return task.parentId ? tasks.find((candidate) => candidate.id === task.parentId) : undefined;
}
