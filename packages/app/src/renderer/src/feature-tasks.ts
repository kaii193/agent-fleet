import type { Task } from "@agent-fleet/shared";

export interface FeatureProgress {
  merged: number;
  total: number;
}

export type FeatureFilter = { kind: "all" } | { kind: "standalone" } | { kind: "feature"; id: string };

const FEATURE_HUES = [262, 200, 150, 30, 330, 100, 0, 180];
const HASH_MULTIPLIER = 31;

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

export function featureIdOf(task: Task): string | null {
  return task.integrationBranch ? task.id : task.parentId;
}

export function featureColor(featureId: string): string {
  let hash = 0;
  for (const character of featureId) hash = (hash * HASH_MULTIPLIER + character.charCodeAt(0)) >>> 0;
  return `hsl(${FEATURE_HUES[hash % FEATURE_HUES.length]} 65% 58%)`;
}

export function listFeatures(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.integrationBranch !== null);
}

export function filterByFeature(tasks: readonly Task[], filter: FeatureFilter): Task[] {
  if (filter.kind === "all") return [...tasks];
  if (filter.kind === "standalone") return tasks.filter((task) => featureIdOf(task) === null);
  return tasks.filter((task) => featureIdOf(task) === filter.id);
}
