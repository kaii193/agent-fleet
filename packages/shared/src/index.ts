export type { Project, Run, RunMergeState, RunRole, RunStatus, Task, TaskStage, Workspace, WorkspaceRepo } from "./domain.ts";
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
  TaskDocument,
  TaskDocuments,
  WorkspaceContext,
  WorktreeDeletionResult,
} from "./protocol.ts";
export { buildDaemonPipePath, DAEMON_METHOD_NAMES, isDaemonMethodName } from "./protocol.ts";
export type { RunEvent } from "./run-event.ts";
