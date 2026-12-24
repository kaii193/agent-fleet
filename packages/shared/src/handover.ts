import type { Task } from "./domain.ts";

// Whether a task is waiting for a person, and why. A task is handed over to the agents once a
// developer has started on it (for a high-risk task, after its plan was approved). Before that it
// may wait for its owner; after it, only for the reasons listed as allowed, each by its own code, so
// the promise "a task that runs is not stopped" can be counted (docs/design/phase-3-finish-or-stop.md).

export type PersonWaitCode =
  | "intake" // before handover: readiness, acceptance probe, a service down at intake, plan approval
  | "stopped-by-person" // a person pressed Stop or closed the pull request
  | "no-draft" // out of budget or rounds stopped buying progress, and the work cannot land as a draft pull request (local landing, sub-task, pull request fix)
  | "wait-exhausted" // blocked, environment or permission, still so after every automatic retry
  | "rescue-gave-up"
  | "rescue-off" // stopped for the Task Rescue Worker, which is off or only watching
  | "approval-after-handover" // a workflow step after the developer waits for approval
  | "unknown"; // anything else: a broken promise to look into

export interface PersonWait {
  code: PersonWaitCode;
  allowed: boolean;
  reason: string;
}

const ALLOWED: ReadonlySet<PersonWaitCode> = new Set(["intake", "stopped-by-person", "no-draft", "wait-exhausted", "rescue-gave-up"]);
const DRAFT_KINDS = new Set(["budget", "stalled", "oscillating"]);
const WAIT_KINDS = new Set(["blocked", "environment", "permission"]);

function wait(code: PersonWaitCode, reason: string | null): PersonWait {
  return { code, allowed: ALLOWED.has(code), reason: (reason ?? "").split("\n")[0] ?? "" };
}

export function isHandedOver(task: Task): boolean {
  return task.devRunIds.length > 0;
}

// rescuerActs: the Task Rescue Worker is on and allowed to act (merge mode), so a task stopped for it
// is handled without a person.
export function personWaitOf(task: Task, rescuerActs: boolean): PersonWait | null {
  const reason = task.needsPerson ?? task.failureReason ?? task.readinessNote;
  if (task.stage === "awaiting-approval") return isHandedOver(task) ? wait("approval-after-handover", "A workflow step after the developer waits for approval") : wait("intake", "The plan waits for approval");
  if (task.stage === "on-hold" || task.stage === "needs-input") return isHandedOver(task) ? wait(task.isStoppedByPerson ? "stopped-by-person" : "unknown", reason) : wait("intake", reason);
  if (task.stage !== "failed") return null;
  if (task.isStoppedByPerson) return wait("stopped-by-person", reason);
  if (task.isRetryable) return null;
  if (task.rescueGaveUp) return wait("rescue-gave-up", task.rescueGaveUp.rootCause);
  if (!isHandedOver(task) || task.spent.rounds === 0) return wait("intake", reason);
  if (task.stopKind && DRAFT_KINDS.has(task.stopKind) && task.needsPerson !== null) return wait("no-draft", reason);
  if (task.stopKind && WAIT_KINDS.has(task.stopKind) && task.needsPerson !== null) return wait("wait-exhausted", reason);
  if (task.stopKind === null && task.needsPerson === null) return rescuerActs ? null : wait("rescue-off", reason);
  return wait("unknown", reason);
}
