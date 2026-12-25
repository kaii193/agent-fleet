import type { Task, TaskClosure } from "@agent-fleet/shared";

const OBSOLETE_REASON_START = "Không cần làm nữa: pull request";
const MERGED_WORDING = "đã merge";

export interface ObsoleteTaskConversion<State> {
  state: State;
  convertedCount: number;
}

function closureOfObsoleteTask(task: Task): TaskClosure | null {
  if (task.stage !== "rejected" || !task.fixesPullRequest || !task.failureReason?.startsWith(OBSOLETE_REASON_START)) return null;
  return {
    kind: task.failureReason.includes(MERGED_WORDING) ? "pull-request-merged" : "pull-request-closed",
    closedBy: "agent-fleet",
    reference: { kind: "pull-request", url: task.fixesPullRequest.url },
    at: task.updatedAt,
  };
}

export function convertObsoleteTasks<State extends { tasks: Task[] }>(state: State): ObsoleteTaskConversion<State> {
  let convertedCount = 0;
  const tasks = state.tasks.map((task): Task => {
    const closure = closureOfObsoleteTask(task);
    if (!closure) return task;
    convertedCount++;
    return { ...task, stage: "not-needed", closure };
  });
  return { state: { ...state, tasks }, convertedCount };
}
