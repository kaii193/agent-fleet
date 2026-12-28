import type { Task } from "@agent-fleet/shared";
import { describeClosure, isDoneElsewhere, rejectionTextOf } from "@agent-fleet/shared";
import type { GroupKey } from "./board-groups";
import { summarizeFailure } from "./failure-text";
import { formatClock } from "./format";

export interface StatusLineContext {
  group: GroupKey;
  waitsFor: readonly string[];
  waitText?: string | null;
  pullRequestAction?: string | null;
}

const TRAILING_REFERENCE_PATTERN = /\s*\(([^()]*#\d+)\)\s*$/;
const SHORT_TITLE_LENGTH = 28;

export function shortNameOf(title: string): string {
  const reference = TRAILING_REFERENCE_PATTERN.exec(title)?.[1];
  if (reference) return reference.slice(reference.indexOf("#"));
  return title.length <= SHORT_TITLE_LENGTH ? title : `${title.slice(0, SHORT_TITLE_LENGTH)}…`;
}

export function unfinishedDependenciesOf(task: Task, tasksById: ReadonlyMap<string, Task>): Task[] {
  return task.dependsOn.map((dependencyId) => tasksById.get(dependencyId)).filter((dependency): dependency is Task => dependency !== undefined && dependency.stage !== "done" && !isDoneElsewhere(dependency));
}

export function dependencyNamesOf(task: Task, tasksById: ReadonlyMap<string, Task>): string[] {
  return unfinishedDependenciesOf(task, tasksById).map((dependency) => shortNameOf(dependency.title));
}

export function dependencyWaitTextOf(task: Task, tasksById: ReadonlyMap<string, Task>, nameOf: (title: string) => string = shortNameOf): string | null {
  const wait = task.dependencyWait;
  if (!wait) return null;
  const namesOf = (taskIds: readonly string[]) => taskIds.map((taskId) => nameOf(tasksById.get(taskId)?.title ?? "a deleted task"));
  const ending = (taskIds: readonly string[], how: string) => (taskIds.length > 0 ? [`${namesOf(taskIds).join(", ")} ${taskIds.length > 1 ? "are" : "is"} ${how}`] : []);
  const parts = [...ending(wait.finish, "finished"), ...ending(wait.merge, "merged")];
  return parts.length > 0 ? `After ${parts.join(" and ")}` : null;
}

export const WRITTEN_AGAIN_TEXT = "The PR Reviewer Worker writes it again at its next check";

function describeStop(task: Task): string {
  const failure = summarizeFailure(task);
  return rejectionTextOf(task) || task.needsPerson || failure?.needed || task.failureSummary || failure?.headline || "Stopped. Open it to resume or answer.";
}

function describeRetry(task: Task): string {
  const retry = task.nextAttemptAt ? `Retries by itself at ${formatClock(task.nextAttemptAt)}` : "Retries by itself soon";
  const next = task.isRetryable ? retry : "Waiting for the Task Rescue Worker";
  const cause = summarizeFailure(task)?.cause;
  return cause ? `${next} · ${cause}` : next;
}

function describeWait(task: Task, waitsFor: readonly string[], waitText: string | null): string {
  const isParked = task.stage === "on-hold" && !task.isChecked;
  if (isParked && task.readinessNote) return task.readinessNote;
  if (task.stage === "checking" || (task.checkRunId && !task.isChecked)) return "Supervisor is checking it";
  if (waitText) return waitText;
  if (waitsFor.length > 0) return `After ${waitsFor.join(", ")}`;
  if (!task.isChecked) return "Not checked yet";
  return task.stage === "on-hold" ? "Ready to start" : "Ready, waiting for a free slot";
}

function describePlanning(task: Task): string {
  return task.planRunIds.length > 1 ? `Writing the plan again (round ${task.planRunIds.length})` : "Writing the plan";
}

function describeDevelopment(task: Task): string {
  if (task.fixRunIds.length > 0 && task.reviewSummary) return `Review asked for fixes: ${task.reviewSummary}`;
  if (task.repoOrder.length > 1) return `Writing the code, step ${Math.min(task.devStepIndex + 1, task.repoOrder.length)} of ${task.repoOrder.length}`;
  return "Writing the code";
}

function describeResult(task: Task, group: GroupKey): string {
  if (task.parentId) return "Merged into the feature branch";
  if (task.landings.some((landing) => landing.state === "open")) return group === "waiting-fix" ? "Pull request open, Agent Fleet is fixing it" : "Pull request open, waiting for a merge";
  if (task.landings.some((landing) => landing.state === "merged")) return "Merged";
  if (task.landings.some((landing) => landing.state === "closed")) return "Pull request closed without a merge";
  return "Finished";
}

export function statusLineOf(task: Task, { group, waitsFor, waitText = null, pullRequestAction = null }: StatusLineContext): string {
  if (pullRequestAction && (task.stage === "done" || task.stage === "landing")) return pullRequestAction;
  switch (task.stage) {
    case "needs-input":
      return task.readinessNote || "Needs more information. Open it to answer.";
    case "awaiting-approval":
      return task.steps[task.stepIndex]?.role === "plan" ? "Approve the plan, or ask for changes" : "Approve the finished review, or reject it";
    case "backlog":
    case "checking":
    case "on-hold":
      return describeWait(task, waitsFor, waitText);
    case "planning":
      return describePlanning(task);
    case "developing":
      return describeDevelopment(task);
    case "reviewing":
      return task.isChecking ? "Agent Fleet is running the gates and acceptance commands" : "Testing every criterion and reviewing the code";
    case "landing":
      return "Opening the pull request";
    case "done":
      return describeResult(task, group);
    case "failed":
      if (group === "rescue-gave-up" && task.rescueGaveUp) return task.rescueGaveUp.needed;
      if (group === "waiting-fix") return WRITTEN_AGAIN_TEXT;
      return group === "retrying" ? describeRetry(task) : describeStop(task);
    case "rejected":
      return task.failureReason ? `Rejected: ${task.failureReason}` : "Rejected";
    case "not-needed":
      return task.closure ? describeClosure(task.closure) : "No longer needed";
  }
}
