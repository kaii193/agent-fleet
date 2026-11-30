import type { Project, Run } from "./domain.ts";
import type { RunEvent } from "./run-event.ts";

export interface DaemonMethods {
  listProjects: { params: Record<string, never>; result: Project[] };
  addProject: { params: { repoPath: string }; result: Project };
  listRuns: { params: Record<string, never>; result: Run[] };
  createRun: { params: { projectId: string; prompt: string }; result: Run };
  stopRun: { params: { runId: string }; result: Run };
  getRunEvents: { params: { runId: string }; result: RunEvent[] };
  getRunDiff: { params: { runId: string }; result: { diff: string } };
  deleteRunWorktree: { params: { runId: string; isUnmergedBranchConfirmed: boolean }; result: WorktreeDeletionResult };
  shutdown: { params: Record<string, never>; result: { acknowledged: true } };
  getDaemonInfo: { params: Record<string, never>; result: DaemonInfo };
}

export interface DaemonInfo {
  maxConcurrentRuns: number;
}

export type WorktreeDeletionResult =
  | { outcome: "deleted"; branch: string }
  | { outcome: "needs-confirmation"; reason: "unmerged-branch"; branch: string };

export type DaemonMethodName = keyof DaemonMethods;

export const DAEMON_METHOD_NAMES = [
  "listProjects",
  "addProject",
  "listRuns",
  "createRun",
  "stopRun",
  "getRunEvents",
  "getRunDiff",
  "deleteRunWorktree",
  "shutdown",
  "getDaemonInfo",
] as const satisfies readonly DaemonMethodName[];

export function isDaemonMethodName(value: unknown): value is DaemonMethodName {
  return typeof value === "string" && (DAEMON_METHOD_NAMES as readonly string[]).includes(value);
}

export interface DaemonRequest {
  id: number;
  method: DaemonMethodName;
  params: unknown;
}

export type DaemonResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export type DaemonNotification =
  | { notification: "run-updated"; run: Run }
  | { notification: "run-event"; runId: string; event: RunEvent };

export type DaemonMessage = DaemonResponse | DaemonNotification;

export function buildDaemonPipePath(username: string): string {
  return `\\\\.\\pipe\\agent-fleet-${username}`;
}
