import type { Task } from "@agent-fleet/shared";

export interface TaskAlert {
  title: string;
  body: string;
}

function isStoppedForThePerson(task: Task): boolean {
  return task.stage === "on-hold" && task.isHeld && !task.isChecked;
}

function hasPullRequestToMerge(task: Task): boolean {
  return task.stage === "done" && task.parentId === null && task.landings.some((landing) => landing.state === "open" && landing.prUrl !== null);
}

export function alertFor(previous: Task | undefined, next: Task): TaskAlert | null {
  if (!previous) return null;
  if (isStoppedForThePerson(next) && !isStoppedForThePerson(previous)) {
    return { title: `Task stopped and needs you: ${next.title}`, body: next.readinessNote ?? next.failureReason ?? "Open Agent Fleet to see why." };
  }
  if (hasPullRequestToMerge(next) && !hasPullRequestToMerge(previous)) {
    return { title: "Pull request ready to merge", body: next.title };
  }
  return null;
}
