import type { StopKind, Task } from "./domain.ts";

const STOPS_OF_THE_AGENTS: ReadonlySet<StopKind> = new Set(["stalled", "oscillating", "budget"]);

// The agents ran out of rounds or stopped getting closer, and nothing in it is the owner's to decide:
// a diagnosis that blames the task's own criteria, an open question or a person's Stop is.
// A real final stop always says what it needs. A landing that failed does not: it only keeps the
// stopKind that made it open a draft.
export function areAgentsStuckOn(task: Task): boolean {
  if (task.stage !== "failed" || !task.stopKind || !STOPS_OF_THE_AGENTS.has(task.stopKind)) return false;
  if (task.needsPerson === null || task.isStoppedByPerson || task.isRetryable || task.rescueGaveUp || task.specEscape) return false;
  return !task.questions.some((question) => question.status === "open");
}
