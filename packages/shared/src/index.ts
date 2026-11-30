export type { Project, Run, RunMergeState, RunStatus, Workspace, WorkspaceRepo } from "./domain.ts";
export type {
  AgentSetup,
  DaemonInfo,
  DaemonMessage,
  DaemonMethodName,
  DaemonMethods,
  DaemonNotification,
  DaemonRequest,
  DaemonResponse,
  RunMergeResult,
  WorkspaceContext,
  WorktreeDeletionResult,
} from "./protocol.ts";
export { buildDaemonPipePath, DAEMON_METHOD_NAMES, isDaemonMethodName } from "./protocol.ts";
export type { RunEvent } from "./run-event.ts";
