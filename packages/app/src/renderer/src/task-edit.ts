import type { DaemonMethods, Task } from "@agent-fleet/shared";

export type TaskEdit = DaemonMethods["updateTask"]["params"]["draft"];

export function draftWithDescription(task: Task, description: string): TaskEdit {
  const { title, goal, acceptance, mode, priority, risk, dependsOn, waitForMerge, targetBranch, parentId, integrationBranch } = task;
  return { title, description, goal, acceptance, mode, priority, risk, dependsOn, waitForMerge, targetBranch, parentId, integrationBranch };
}
