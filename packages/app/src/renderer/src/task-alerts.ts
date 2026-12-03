import type { Task } from "@agent-fleet/shared";

export interface TaskAlert {
  title: string;
  body: string;
}

const WORKING_STAGES: ReadonlySet<Task["stage"]> = new Set(["checking", "planning", "developing", "reviewing", "landing"]);

function wasStoppedWhileWorking(previous: Task, next: Task): boolean {
  return next.stage === "failed" && !next.isRetryable && WORKING_STAGES.has(previous.stage);
}

function hasPullRequestToMerge(task: Task): boolean {
  return task.stage === "done" && task.parentId === null && task.landings.some((landing) => landing.state === "open" && landing.prUrl !== null);
}

export function alertFor(previous: Task | undefined, next: Task): TaskAlert | null {
  if (!previous) return null;
  if (next.needsPerson && next.needsPerson !== previous.needsPerson) return { title: `Task needs you: ${next.title}`, body: next.needsPerson };
  if (wasStoppedWhileWorking(previous, next)) {
    return { title: `Task stopped and needs you: ${next.title}`, body: next.readinessNote ?? next.failureReason ?? "Open Agent Fleet to see why." };
  }
  if (hasPullRequestToMerge(next) && !hasPullRequestToMerge(previous)) {
    return { title: "Pull request ready to merge", body: next.title };
  }
  return null;
}
