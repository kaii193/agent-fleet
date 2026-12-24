import type { UpdateStatus } from "../../ipc-contract";

export interface RunningWork {
  runningTasks: number;
  otherRuns: number;
}

export function isWorkRunning({ runningTasks, otherRuns }: RunningWork): boolean {
  return runningTasks + otherRuns > 0;
}

function countOf(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function describeRunningWork({ runningTasks, otherRuns }: RunningWork): string {
  const others = countOf(otherRuns, "quick run or review", "quick runs or reviews");
  if (runningTasks === 0) return `${others} ${otherRuns === 1 ? "is" : "are"} running.`;
  const tasks = countOf(runningTasks, "task", "tasks");
  if (otherRuns > 0) return `${tasks} and ${others} are running.`;
  return `${tasks} ${runningTasks === 1 ? "is" : "are"} running.`;
}

export function describeRestartCost({ runningTasks }: RunningWork): string {
  if (runningTasks === 0) return "If you update now, that work stops.";
  if (runningTasks === 1) return "If you update now, the step it is on starts again from the beginning.";
  return "If you update now, the step each one is on starts again from the beginning.";
}

export function describeWaiting(work: RunningWork | null): string {
  if (!work || !isWorkRunning(work)) return "Waiting for agents";
  if (work.runningTasks > 0) return `Waiting for ${countOf(work.runningTasks, "task", "tasks")}`;
  return `Waiting for ${countOf(work.otherRuns, "agent", "agents")}`;
}

export function updateButtonLabel(status: UpdateStatus): string | null {
  if (!status.latest) return null;
  if (status.phase === "downloading") return `Downloading ${status.progressPercent}%`;
  if (status.phase === "waiting") return describeWaiting(status.waitingFor);
  if (status.phase === "installing") return "Installing…";
  return `Update ${status.latest.version}`;
}
