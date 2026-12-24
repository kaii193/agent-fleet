import type { Task, TaskDependencyWait, TaskLanding, TaskStack } from "@agent-fleet/shared";
import { isDoneElsewhere, isDoneForDependents } from "@agent-fleet/shared";

export interface DependencyContext {
  targetBranchOf(task: Task): string;
  opensPullRequest(task: Task): boolean;
  isDraft(landing: TaskLanding): boolean;
  holdsMergedWork(base: TaskStack, earlier: Task): boolean;
}

export interface DependencyGate {
  ready: boolean;
  stack: TaskStack | null;
  wait: TaskDependencyWait | null;
}

export interface MergedWorkQuestion {
  base: TaskStack;
  earlier: Task;
}

export const TRUST_TASK_FIELDS: DependencyContext = {
  targetBranchOf: (task) => task.targetBranch ?? "",
  opensPullRequest: () => true,
  isDraft: (landing) => landing.pullRequest?.isDraft ?? false,
  holdsMergedWork: () => false,
};

export const WAITING_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "checking"]);
const NOT_ONE_CHAIN = "their branches are not one chain";

function openLandingToStackOn(task: Task): (TaskLanding & { prUrl: string }) | null {
  const unmerged = task.landings.filter((landing) => landing.state !== "merged" && landing.state !== "local");
  const [landing] = unmerged;
  if (unmerged.length !== 1 || !landing?.prUrl || landing.state !== "open" || landing.projectId !== task.homeProjectId) return null;
  return { ...landing, prUrl: landing.prUrl };
}

function isFinishedWithOpenPullRequest(task: Task, context: DependencyContext): boolean {
  const isWaitingForAutoMerge = task.stage === "landing" && task.landings.some((landing) => landing.state === "open" && landing.autoMerge);
  if (task.stage !== "done" && !isWaitingForAutoMerge) return false;
  const isWorkUnfinished = task.stopKind !== null || task.passedSteps.length > 0 || task.reviewVerdict === "blocking" || (task.ledger.at(-1)?.notMet.length ?? 0) > 0;
  return !isWorkUnfinished && !task.landings.some((landing) => context.isDraft(landing));
}

function chainOf(task: Task, tasksById: ReadonlyMap<string, Task>): Set<string> {
  const chain = new Set<string>();
  for (let current: Task | undefined = task; current && !chain.has(current.id); current = tasksById.get(current.stack?.taskId ?? "")) chain.add(current.id);
  return chain;
}

function everythingBefore(task: Task, tasksById: ReadonlyMap<string, Task>): Set<string> {
  const earlier = chainOf(task, tasksById);
  const pending = [...task.dependsOn];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (earlier.has(id)) continue;
    earlier.add(id);
    pending.push(...(tasksById.get(id)?.dependsOn ?? []));
  }
  return earlier;
}

function whereItsWorkIs(taskId: string, tasksById: ReadonlyMap<string, Task>): string {
  const seen = new Set<string>();
  let id = taskId;
  for (let task = tasksById.get(id); task?.stage === "done" && task.stack && isDoneForDependents(task) && !seen.has(id); task = tasksById.get(id)) {
    seen.add(id);
    id = task.stack.taskId;
  }
  return id;
}

function holdersOfEarlierWork(task: Task, tasksById: ReadonlyMap<string, Task>): string[] {
  return [...new Set(task.dependsOn.map((dependencyId) => whereItsWorkIs(dependencyId, tasksById)))];
}

function unmergedDependenciesOf(task: Task, tasksById: ReadonlyMap<string, Task>): string[] {
  return holdersOfEarlierWork(task, tasksById).filter((dependencyId) => {
    const dependency = tasksById.get(dependencyId);
    return !dependency || !isDoneForDependents(dependency);
  });
}

function changedHomeRepositoryOf(task: Task, earlier: Task): boolean {
  if (isDoneElsewhere(earlier)) return earlier.homeProjectId === task.homeProjectId;
  return earlier.landings.some((landing) => landing.projectId === task.homeProjectId && landing.state === "merged");
}

function isMergedWorkMissingOn(top: Task, base: TaskStack, task: Task, tasksById: ReadonlyMap<string, Task>, context: DependencyContext): boolean {
  const beforeTop = everythingBefore(top, tasksById);
  const uncertain = holdersOfEarlierWork(task, tasksById)
    .map((dependencyId) => tasksById.get(dependencyId))
    .filter((dependency) => dependency !== undefined)
    .filter((dependency) => isDoneForDependents(dependency) && !beforeTop.has(dependency.id) && changedHomeRepositoryOf(task, dependency) && context.targetBranchOf(dependency) === context.targetBranchOf(task));
  return uncertain.filter((dependency) => !context.holdsMergedWork(base, dependency)).length > 0;
}

function whyTaskNeedsMerges(task: Task, context: DependencyContext): string | null {
  if (task.waitForMerge) return "this task asks for the merged version";
  if (task.parentId) return "a sub-task starts from its parent's branch";
  if (task.integrationBranch) return "a parent task has its own branch";
  if (task.fixesPullRequest) return "this task works on an existing pull request";
  if (task.devRunIds.length > 0) return "this task already started from another branch";
  if (!context.opensPullRequest(task)) return "this repository does not use pull requests";
  return null;
}

function whyDependencyNeedsMerge(task: Task, dependency: Task, context: DependencyContext): string | null {
  if (dependency.homeProjectId !== task.homeProjectId) return "it is in another repository";
  const [wanted, given] = [context.targetBranchOf(task), context.targetBranchOf(dependency)];
  if (wanted !== given) return `the target branches differ: ${wanted} and ${given}`;
  if (isFinishedWithOpenPullRequest(dependency, context) && !openLandingToStackOn(dependency)) return "it has more than one open pull request";
  return null;
}

function stackOn(dependency: Task): TaskStack | null {
  const landing = openLandingToStackOn(dependency);
  return landing ? { taskId: dependency.id, prUrl: landing.prUrl, branch: landing.branch, head: null, closedAt: null } : null;
}

function waitOf(finish: string[], merge: string[], reasons: readonly string[]): DependencyGate {
  return { ready: false, stack: null, wait: { finish, merge, reason: [...new Set(reasons)].join("; ") || null } };
}

function freshGate(task: Task, unmerged: readonly string[], tasksById: ReadonlyMap<string, Task>, context: DependencyContext): DependencyGate {
  if (unmerged.length === 0) return { ready: true, stack: null, wait: null };
  const finish: string[] = [];
  const merge: string[] = [];
  const reasons: string[] = [];
  const stackable: Task[] = [];
  const taskReason = whyTaskNeedsMerges(task, context);
  for (const dependencyId of unmerged) {
    const dependency = tasksById.get(dependencyId);
    const isMergedByAgentFleet = dependency !== undefined && dependency.parentId !== null && dependency.parentId === task.parentId;
    if (!dependency || !context.opensPullRequest(dependency) || isMergedByAgentFleet || dependency.parentId === task.id) {
      finish.push(dependencyId);
      continue;
    }
    const reason = taskReason ?? whyDependencyNeedsMerge(task, dependency, context);
    if (reason) {
      merge.push(dependencyId);
      reasons.push(reason);
    } else if (isFinishedWithOpenPullRequest(dependency, context)) stackable.push(dependency);
    else finish.push(dependencyId);
  }
  const top = stackable.find((candidate) => stackable.every((other) => chainOf(candidate, tasksById).has(other.id)));
  const stack = top ? stackOn(top) : null;
  if (top && stack && finish.length === 0 && merge.length === 0) {
    if (isMergedWorkMissingOn(top, stack, task, tasksById, context)) return waitOf([], [top.id], [NOT_ONE_CHAIN]);
    return { ready: true, stack, wait: null };
  }
  const comingBefore = finish.map((dependencyId) => tasksById.get(dependencyId)).filter((dependency) => dependency !== undefined).map((dependency) => everythingBefore(dependency, tasksById));
  const separate = top && finish.length === 0 ? [] : stackable.filter((candidate) => !comingBefore.some((earlier) => earlier.has(candidate.id)));
  if (separate.length === 0) return waitOf(finish, merge, reasons);
  return waitOf(finish, [...merge, ...separate.map((candidate) => candidate.id)], [...reasons, NOT_ONE_CHAIN]);
}

function isCoveredByOwnStack(task: Task, unmerged: readonly string[], tasksById: ReadonlyMap<string, Task>): boolean {
  if (!task.stack || task.stack.closedAt || task.waitForMerge) return false;
  const base = tasksById.get(task.stack.taskId);
  const chain = base ? chainOf(base, tasksById) : new Set([task.stack.taskId]);
  return unmerged.every((dependencyId) => chain.has(dependencyId));
}

export function dependencyGateOf(task: Task, tasksById: ReadonlyMap<string, Task>, context: DependencyContext = TRUST_TASK_FIELDS): DependencyGate {
  const unmerged = unmergedDependenciesOf(task, tasksById);
  const kept: DependencyGate = { ready: true, stack: task.stack, wait: null };
  const hasStarted = task.devRunIds.length > 0;
  if (hasStarted && (unmerged.length === 0 || isCoveredByOwnStack(task, unmerged, tasksById))) return kept;
  const fresh = freshGate(task, unmerged, tasksById, context);
  if (fresh.ready || !isCoveredByOwnStack(task, unmerged, tasksById)) return fresh.ready ? fresh : { ...fresh, stack: task.stack };
  return kept;
}

export function mergedWorkToCheck(task: Task, tasksById: ReadonlyMap<string, Task>, context: DependencyContext): MergedWorkQuestion[] {
  const questions: MergedWorkQuestion[] = [];
  const holdsMergedWork = (base: TaskStack, earlier: Task): boolean => {
    questions.push({ base, earlier });
    return false;
  };
  dependencyGateOf(task, tasksById, { ...context, holdsMergedWork });
  return questions;
}
