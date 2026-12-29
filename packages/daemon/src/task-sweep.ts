import type { PullRequestChecks, SweepReport, SweepTaskNote, Task, TaskOutcomes } from "@agent-fleet/shared";
import { isDoneElsewhere } from "@agent-fleet/shared";

const MS_PER_HOUR = 3_600_000;
const WAITING_STAGE_LABELS: Partial<Record<Task["stage"], string>> = {
  "needs-input": "Needs input",
  "awaiting-approval": "Waiting for plan approval",
};
const FAILING_CONCLUSIONS = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const FAILING_STATES = new Set(["FAILURE", "ERROR"]);
const PENDING_STATES = new Set(["PENDING", "EXPECTED"]);

export interface CheckRollupEntry {
  status?: string | null | undefined;
  conclusion?: string | null | undefined;
  state?: string | null | undefined;
  name?: string | null | undefined;
  context?: string | null | undefined;
  workflowName?: string | null | undefined;
  startedAt?: string | null | undefined;
}

// GitHub can start the same workflow twice for one commit and cancel the first run. The cancelled
// checks say nothing once a later run of the same check exists. A cancelled check on its own still fails.
export function withoutReplacedRuns<Entry extends CheckRollupEntry>(rollup: readonly Entry[]): Entry[] {
  const isLaterRunOf = (cancelled: Entry, other: Entry) =>
    other.conclusion !== "CANCELLED" && other.name === cancelled.name && other.workflowName === cancelled.workflowName && Date.parse(other.startedAt ?? "") >= Date.parse(cancelled.startedAt ?? "");
  return rollup.filter((entry) => entry.conclusion !== "CANCELLED" || !entry.name || !rollup.some((other) => isLaterRunOf(entry, other)));
}

export function failingCheckNamesOf(rollup: readonly CheckRollupEntry[]): string[] {
  return withoutReplacedRuns(rollup)
    .filter((check) => [check.conclusion, check.state].some((outcome) => FAILING_CONCLUSIONS.has(outcome ?? "") || FAILING_STATES.has(outcome ?? "")))
    .map((check) => check.name ?? check.context ?? "unnamed check");
}

function isStoppedForDependents(dependency: Task): boolean {
  return dependency.stage === "failed" || dependency.stage === "rejected" || (dependency.stage === "not-needed" && !isDoneElsewhere(dependency));
}

export function findBlockedTasks(tasks: readonly Task[]): SweepTaskNote[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return tasks
    .filter((task) => task.stage === "backlog")
    .flatMap((task) => {
      const stoppedDependencies = task.dependsOn
        .map((dependencyId) => byId.get(dependencyId))
        .filter((dependency): dependency is Task => dependency !== undefined && isStoppedForDependents(dependency));
      if (stoppedDependencies.length === 0) return [];
      const names = stoppedDependencies.map((dependency) => `"${dependency.title}" (${dependency.stage})`).join(", ");
      return [{ taskId: task.id, title: task.title, note: `Waits for ${names}` }];
    });
}

export function findWaitingTasks(tasks: readonly Task[], now: Date, waitLimitMs: number): SweepTaskNote[] {
  return tasks.flatMap((task) => {
    const label = WAITING_STAGE_LABELS[task.stage];
    const waitedMs = now.getTime() - Date.parse(task.updatedAt);
    if (!label || waitedMs < waitLimitMs) return [];
    return [{ taskId: task.id, title: task.title, note: `${label} for ${formatHours(waitedMs / MS_PER_HOUR)}` }];
  });
}

export function summarizeChecks(rollup: readonly CheckRollupEntry[]): PullRequestChecks {
  if (rollup.length === 0) return "none";
  const isFailing = (entry: CheckRollupEntry) => FAILING_CONCLUSIONS.has(entry.conclusion ?? "") || FAILING_STATES.has(entry.state ?? "");
  const isPending = (entry: CheckRollupEntry) => (entry.status ? entry.status !== "COMPLETED" : PENDING_STATES.has(entry.state ?? ""));
  const current = withoutReplacedRuns(rollup);
  if (current.some(isFailing)) return "failing";
  if (current.some(isPending)) return "pending";
  return "passing";
}

export function hoursBetween(from: string, to: Date): number {
  return (to.getTime() - Date.parse(from)) / MS_PER_HOUR;
}

export function formatHours(hours: number): string {
  return hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`;
}

const MS_PER_DAY = 24 * 3_600_000;

// Success measured after the fact: a pull request merged without a person adding commits, and a task
// nobody reopened, did what was asked; the rest did not, whatever its checks said.
export function taskOutcomesOf(tasks: readonly Task[], now: Date, days = 7): TaskOutcomes {
  const since = now.getTime() - days * MS_PER_DAY;
  const recent = (at: string | null | undefined) => Boolean(at) && Date.parse(at ?? "") >= since;
  const merged = tasks.flatMap((task) => task.landings).filter((landing) => landing.state === "merged" && landing.prUrl && recent(landing.settledAt));
  return {
    days,
    merged: merged.length,
    mergedAsIs: merged.filter((landing) => landing.changedByPerson === false).length,
    changedByPerson: merged.filter((landing) => landing.changedByPerson === true).length,
    reopened: tasks.filter((task) => recent(task.reopenedAt)).length,
    specEscapes: tasks.filter((task) => recent(task.specEscape?.at)).map((task) => ({ title: task.title, reason: task.specEscape?.reason ?? "" })),
  };
}

export function renderSweepReport(report: Omit<SweepReport, "reportPath">): string {
  const section = (title: string, lines: readonly string[]) => [`## ${title} (${lines.length})`, ...(lines.length > 0 ? lines : ["- none"]), ""];
  return [
    `# Agent Fleet sweep · ${report.finishedAt}`,
    "",
    ...section(
      "Stopped runs",
      report.stoppedRuns.map((run) => `- ${run.title} · run ${run.runId.slice(0, 8)} · ${run.reason ?? `no activity for ${run.idleMinutes} min`}`),
    ),
    ...section("Retried tasks", report.retriedTasks.map((task) => `- ${task.title} · ${task.note}`)),
    ...section("Blocked tasks", report.blockedTasks.map((task) => `- ${task.title} · ${task.note}`)),
    ...section("Waiting for a person", report.waitingTasks.map((task) => `- ${task.title} · ${task.note}`)),
    ...section(
      "Pull requests to look at",
      report.stalePullRequests.map((pr) => `- ${pr.title} · ${pr.prUrl} · open ${formatHours(pr.ageHours)} · checks ${pr.checks}`),
    ),
    ...section("Sweep errors", report.errors.map((error) => `- ${error}`)),
    ...(report.outcomes
      ? [`## Finished tasks, last ${report.outcomes.days} days`, `- Pull requests merged: ${report.outcomes.merged} (as Agent Fleet left them: ${report.outcomes.mergedAsIs}; a person added commits first: ${report.outcomes.changedByPerson}; unknown: ${report.outcomes.merged - report.outcomes.mergedAsIs - report.outcomes.changedByPerson})`, `- Tasks reopened: ${report.outcomes.reopened}`, `- Problems with the task itself found only after it was handed over: ${report.outcomes.specEscapes.length}`, ...report.outcomes.specEscapes.map((escape) => `  - ${escape.title}: ${escape.reason}`), ""]
      : []),
  ].join("\n");
}
