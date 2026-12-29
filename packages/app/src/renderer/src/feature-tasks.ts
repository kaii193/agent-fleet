import type { Task } from "@agent-fleet/shared";
import { areAgentsStuckOn, describeClosure, isDoneElsewhere } from "@agent-fleet/shared";

export interface FeatureProgress {
  merged: number;
  total: number;
}

export interface FeatureParts {
  running: number;
  waiting: number;
  held: number;
  stopped: number;
}

export interface FeatureStatus {
  text: string;
  tone: "attention" | "active" | "waiting" | "done";
  startIds: string[];
  startLabel: string;
  canHold: boolean;
}

export type FeatureFilter = { kind: "all" } | { kind: "standalone" } | { kind: "feature"; id: string };

const FEATURE_HUES = [265, 178, 40, 330, 295, 190];
const HASH_MULTIPLIER = 31;
const ACTIVE_STAGES: ReadonlySet<Task["stage"]> = new Set(["checking", "planning", "developing", "reviewing", "landing"]);
const STOPPED_STAGES: ReadonlySet<Task["stage"]> = new Set(["failed", "rejected"]);
const HELD_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "needs-input", "awaiting-approval"]);

export function subTasksOf(parent: Task, tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.parentId === parent.id);
}

export function featureProgress(parent: Task, tasks: readonly Task[]): FeatureProgress {
  const children = subTasksOf(parent, tasks);
  return { merged: children.filter((child) => child.stage === "done" || isDoneElsewhere(child)).length, total: children.length };
}

export function featureParts(parent: Task, tasks: readonly Task[]): FeatureParts {
  const children = subTasksOf(parent, tasks);
  return {
    running: children.filter((child) => ACTIVE_STAGES.has(child.stage)).length,
    waiting: children.filter((child) => child.stage === "backlog").length,
    held: children.filter((child) => HELD_STAGES.has(child.stage)).length,
    stopped: children.filter((child) => STOPPED_STAGES.has(child.stage)).length,
  };
}

function idsToStart(parent: Task, tasks: readonly Task[]): string[] {
  const parts = subTasksOf(parent, tasks).filter((child) => child.stage === "on-hold" || child.stage === "failed");
  const parentIds = parent.stage === "on-hold" || parent.stage === "failed" ? [parent.id] : [];
  return [...parentIds, ...parts.map((part) => part.id)];
}

export function describeFeatureStatus(parent: Task, tasks: readonly Task[]): FeatureStatus {
  const parts = featureParts(parent, tasks);
  const base = { startIds: idsToStart(parent, tasks), startLabel: parts.stopped > 0 ? "Restart stopped parts" : "Start feature", canHold: parent.stage === "backlog" };
  const openPullRequest = parent.landings.find((landing) => landing.state === "open");
  if (parent.stage === "done" && openPullRequest) return { ...base, text: "Pull request open, waiting for your merge", tone: "done" };
  if (parent.stage === "done") return { ...base, text: "Merged", tone: "done" };
  if (parent.stage === "not-needed") return { ...base, text: parent.closure ? describeClosure(parent.closure) : "No longer needed", tone: "done" };
  if (STOPPED_STAGES.has(parent.stage)) return { ...base, text: parent.failureReason ?? "The final check stopped", tone: "attention", startLabel: "Restart feature" };
  if (ACTIVE_STAGES.has(parent.stage)) return { ...base, text: "Checking the whole branch before the pull request", tone: "active" };
  const stoppedParts = subTasksOf(parent, tasks).filter((part) => STOPPED_STAGES.has(part.stage) && !part.isRetryable);
  const needsPerson = stoppedParts.some((part) => !areAgentsStuckOn(part));
  if (parts.stopped > 0 && needsPerson) return { ...base, text: `${parts.stopped} part(s) stopped; at least one needs you`, tone: "attention" };
  if (stoppedParts.length > 0) return { ...base, text: `${parts.stopped} part(s) stopped; the agents could not finish them`, tone: "attention" };
  if (parts.stopped > 0) return { ...base, text: `${parts.stopped} part(s) hit a problem and will fix themselves`, tone: "active" };
  if (parent.stage === "on-hold") return { ...base, text: parts.running > 0 ? "On hold after the running parts finish" : "On hold", tone: "waiting" };
  if (parts.running > 0) return { ...base, text: "Parts in progress", tone: "active" };
  if (parts.held > 0 && parts.waiting === 0) return { ...base, text: "Parts on hold", tone: "waiting" };
  return { ...base, text: "Waiting for a free slot", tone: "waiting" };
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

export function listFeatures(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.integrationBranch !== null);
}

export function filterByFeature(tasks: readonly Task[], filter: FeatureFilter): Task[] {
  if (filter.kind === "all") return [...tasks];
  if (filter.kind === "standalone") return tasks.filter((task) => featureIdOf(task) === null);
  return tasks.filter((task) => featureIdOf(task) === filter.id);
}
