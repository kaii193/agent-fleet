import type { Task, TaskClosure, TaskClosureReference, TaskStage } from "./domain.ts";

const MARKABLE_STAGES: ReadonlySet<TaskStage> = new Set(["on-hold", "backlog", "needs-input", "awaiting-approval", "failed", "rejected"]);
const CLOSERS: Record<TaskClosure["closedBy"], string> = {
  "agent-fleet": "Agent Fleet",
  "app-user": "a person in the app",
  "mcp-user": "a person through MCP",
};

export function isDoneElsewhere(task: Pick<Task, "stage" | "closure">): boolean {
  return task.stage === "not-needed" && task.closure?.kind === "done-elsewhere";
}

export function isDoneForDependents(task: Pick<Task, "stage" | "closure" | "landings">): boolean {
  if (isDoneElsewhere(task)) return true;
  return task.stage === "done" && task.landings.every((landing) => landing.state === "merged" || landing.state === "local");
}

export function neverFinishesForDependents(task: Pick<Task, "stage" | "closure">): boolean {
  return task.stage === "rejected" || (task.stage === "not-needed" && !isDoneElsewhere(task));
}

export function canMarkDoneElsewhere(stage: TaskStage): boolean {
  return MARKABLE_STAGES.has(stage);
}

export function describeClosureReference(reference: TaskClosureReference): string {
  return reference.kind === "commit" ? `commit ${reference.commit}` : `pull request ${reference.url}`;
}

export function describeClosure(closure: TaskClosure): string {
  const reference = describeClosureReference(closure.reference);
  const closer = CLOSERS[closure.closedBy];
  if (closure.kind === "done-elsewhere") return `Done elsewhere, marked by ${closer}: ${reference}.`;
  if (closure.kind === "replaced") return `Closed by ${closer}: a newer task fixes ${reference}.`;
  const ending = closure.kind === "pull-request-merged" ? "was merged" : "was closed without a merge";
  return `Closed by ${closer}: ${reference} ${ending}, so nothing is left to fix on it.`;
}
