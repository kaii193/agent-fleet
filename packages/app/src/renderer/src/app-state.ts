import type { Project, Run, RunEvent } from "@agent-fleet/shared";
import type { DaemonConnectionStatus } from "../../ipc-contract";

export interface AppState {
  connectionStatus: DaemonConnectionStatus;
  projects: Project[];
  runs: Run[];
  selectedRunId: string | null;
  selectedRunEvents: RunEvent[];
  errorMessage: string | null;
}

export type AppAction =
  | { type: "connection-changed"; status: DaemonConnectionStatus }
  | { type: "snapshot-loaded"; projects: Project[]; runs: Run[] }
  | { type: "project-added"; project: Project }
  | { type: "run-updated"; run: Run }
  | { type: "run-selected"; runId: string; events: RunEvent[] }
  | { type: "run-event-received"; runId: string; event: RunEvent }
  | { type: "error-raised"; message: string }
  | { type: "error-dismissed" };

export const INITIAL_APP_STATE: AppState = {
  connectionStatus: "connecting",
  projects: [],
  runs: [],
  selectedRunId: null,
  selectedRunEvents: [],
  errorMessage: null,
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
      return { ...state, projects: action.projects, runs: action.runs };
    case "project-added":
      return { ...state, projects: upsertById(state.projects, action.project) };
    case "run-updated":
      return { ...state, runs: upsertById(state.runs, action.run) };
    case "run-selected":
      return { ...state, selectedRunId: action.runId, selectedRunEvents: action.events };
    case "run-event-received":
      return appendEventIfSelected(state, action.runId, action.event);
    case "error-raised":
      return { ...state, errorMessage: action.message };
    case "error-dismissed":
      return { ...state, errorMessage: null };
  }
}

export function sortRunsNewestFirst(runs: readonly Run[]): Run[] {
  return [...runs].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}
