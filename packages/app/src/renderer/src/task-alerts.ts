import type { Task } from "@agent-fleet/shared";

export interface TaskAlert {
  title: string;
  body: string;
}

export function alertFor(previous: Task | undefined, next: Task): TaskAlert | null {
  if (!previous) return null;
  const decided = next.decisions.at(-1);
  if ((decided?.by === "rescue-worker" || decided?.by === "planner") && next.decisions.length > previous.decisions.length) {
    return { title: `Agent decided for: ${next.title}`, body: `${decided.reason ?? decided.note} Stop the task and answer it if you disagree.` };
  }
  return null;
}
