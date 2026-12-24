import type { DaemonInfo, Project, PullRequestReview, Run, RunEvent, Task, Workspace } from "@agent-fleet/shared";
import type { DaemonConnectionStatus } from "../../ipc-contract";

export type BoardFilter = { kind: "all" } | { kind: "workspace"; id: string } | { kind: "project"; id: string };
export type BoardView = "fleet" | "tasks" | "prs" | "workers" | "agents" | "workflows";

export interface ContextStatus {
  path: string;
  hasContent: boolean;
}

export interface AppState {
  connectionStatus: DaemonConnectionStatus;
  daemonInfo: DaemonInfo | null;
  workspaces: Workspace[];
  contextStatus: Record<string, ContextStatus>;
  projects: Project[];
  runs: Run[];
  tasks: Task[];
  areTasksLoaded: boolean;
  pullRequestReviews: PullRequestReview[];
  areReviewsLoaded: boolean;
  selectedTaskId: string | null;
  filter: BoardFilter;
  view: BoardView;
  selectedRunId: string | null;
  selectedRunEvents: RunEvent[];
  editingContextWorkspaceId: string | null;
  errorMessage: string | null;
  noticeMessage: string | null;
}

export type AppAction =
  | { type: "connection-changed"; status: DaemonConnectionStatus }
  | { type: "snapshot-loaded"; projects: Project[]; runs: Run[]; daemonInfo: DaemonInfo }
  | { type: "workspaces-loaded"; workspaces: Workspace[]; contextStatus: Record<string, ContextStatus> }
  | { type: "project-added"; project: Project }
  | { type: "filter-changed"; filter: BoardFilter }
  | { type: "view-changed"; view: BoardView }
  | { type: "run-updated"; run: Run }
  | { type: "tasks-loaded"; tasks: Task[] }
  | { type: "task-updated"; task: Task }
  | { type: "pull-request-reviews-loaded"; reviews: PullRequestReview[] }
  | { type: "daemon-info-loaded"; daemonInfo: DaemonInfo }
  | { type: "task-deleted"; taskId: string; runIds: string[] }
  | { type: "task-selected"; taskId: string }
  | { type: "task-deselected" }
  | { type: "run-selected"; runId: string; events: RunEvent[] }
  | { type: "run-deselected" }
  | { type: "run-event-received"; runId: string; event: RunEvent }
  | { type: "context-editor-opened"; workspaceId: string }
  | { type: "context-editor-closed" }
  | { type: "error-raised"; message: string }
  | { type: "error-dismissed" }
  | { type: "notice-raised"; message: string }
  | { type: "notice-dismissed" };

export const INITIAL_APP_STATE: AppState = {
  connectionStatus: "connecting",
  daemonInfo: null,
  workspaces: [],
  contextStatus: {},
  projects: [],
  runs: [],
  tasks: [],
  areTasksLoaded: false,
  pullRequestReviews: [],
  areReviewsLoaded: false,
  selectedTaskId: null,
  filter: { kind: "all" },
  view: "fleet",
  selectedRunId: null,
  selectedRunEvents: [],
  editingContextWorkspaceId: null,
  errorMessage: null,
  noticeMessage: null,
};

function upsertById<T extends { id: string }>(items: readonly T[], item: T): T[] {
  const exists = items.some((candidate) => candidate.id === item.id);
  return exists ? items.map((candidate) => (candidate.id === item.id ? item : candidate)) : [...items, item];
}

function appendEventIfSelected(state: AppState, runId: string, event: RunEvent): AppState {
  if (runId !== state.selectedRunId) return state;
  return { ...state, selectedRunEvents: [...state.selectedRunEvents, event] };
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "connection-changed":
      return { ...state, connectionStatus: action.status };
    case "snapshot-loaded":
      return { ...state, projects: action.projects, runs: action.runs, daemonInfo: action.daemonInfo };
    case "workspaces-loaded":
      return { ...state, workspaces: action.workspaces, contextStatus: action.contextStatus };
    case "project-added":
      return { ...state, projects: upsertById(state.projects, action.project) };
    case "filter-changed":
      return { ...state, filter: action.filter };
    case "view-changed":
      return { ...state, view: action.view };
    case "run-updated":
      return { ...state, runs: upsertById(state.runs, action.run) };
    case "tasks-loaded":
      return { ...state, tasks: action.tasks, areTasksLoaded: true };
    case "daemon-info-loaded":
      return { ...state, daemonInfo: action.daemonInfo };
    case "task-updated":
      return { ...state, tasks: upsertById(state.tasks, action.task) };
    case "pull-request-reviews-loaded":
      return { ...state, pullRequestReviews: action.reviews, areReviewsLoaded: true };
    case "task-deleted":
      return {
        ...state,
        tasks: state.tasks.filter((task) => task.id !== action.taskId),
        runs: state.runs.filter((run) => !action.runIds.includes(run.id)),
        selectedTaskId: state.selectedTaskId === action.taskId ? null : state.selectedTaskId,
      };
    case "task-selected":
      return { ...state, selectedTaskId: action.taskId, selectedRunId: null, selectedRunEvents: [], editingContextWorkspaceId: null };
    case "task-deselected":
      return { ...state, selectedTaskId: null };
    case "run-selected":
      return { ...state, selectedRunId: action.runId, selectedRunEvents: action.events, editingContextWorkspaceId: null, selectedTaskId: null };
    case "run-deselected":
      return { ...state, selectedRunId: null, selectedRunEvents: [] };
    case "run-event-received":
      return appendEventIfSelected(state, action.runId, action.event);
    case "context-editor-opened":
      return { ...state, editingContextWorkspaceId: action.workspaceId, selectedRunId: null, selectedRunEvents: [] };
    case "context-editor-closed":
      return { ...state, editingContextWorkspaceId: null };
    case "error-raised":
      return { ...state, errorMessage: action.message };
    case "error-dismissed":
      return { ...state, errorMessage: null };
    case "notice-raised":
      return { ...state, noticeMessage: action.message };
    case "notice-dismissed":
      return { ...state, noticeMessage: null };
  }
}
