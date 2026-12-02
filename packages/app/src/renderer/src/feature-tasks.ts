import type { Task } from "@agent-fleet/shared";

export interface FeatureProgress {
  merged: number;
  total: number;
}

export type FeatureFilter = { kind: "all" } | { kind: "standalone" } | { kind: "feature"; id: string };

const FEATURE_HUES = [265, 178, 40, 330, 295, 190];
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

export function featureHue(featureId: string): number {
  let hash = 0;
  for (const character of featureId) hash = (hash * HASH_MULTIPLIER + character.charCodeAt(0)) >>> 0;
  return FEATURE_HUES[hash % FEATURE_HUES.length] ?? FEATURE_HUES[0] ?? 0;
}

const ACTIVE_STAGES: ReadonlySet<Task["stage"]> = new Set(["checking", "planning", "developing", "reviewing", "landing"]);

export function hasActiveParts(parent: Task, tasks: readonly Task[]): boolean {
  return subTasksOf(parent, tasks).some((part) => ACTIVE_STAGES.has(part.stage));
}

export function boardStageOf(task: Task, tasks: readonly Task[]): Task["stage"] {
  if (!task.integrationBranch || ACTIVE_STAGES.has(task.stage) || task.stage === "done") return task.stage;
  return hasActiveParts(task, tasks) ? "developing" : task.stage;
}

export function listFeatures(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.integrationBranch !== null);
}

export function filterByFeature(tasks: readonly Task[], filter: FeatureFilter): Task[] {
  if (filter.kind === "all") return [...tasks];
  if (filter.kind === "standalone") return tasks.filter((task) => featureIdOf(task) === null);
  return tasks.filter((task) => featureIdOf(task) === filter.id);
}
