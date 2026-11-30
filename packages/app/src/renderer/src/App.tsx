import { useCallback, useEffect, useReducer } from "react";
import type { DaemonNotification } from "@agent-fleet/shared";
import { appReducer, INITIAL_APP_STATE, sortRunsNewestFirst, type AppAction } from "./app-state";
import { NewRunForm } from "./components/NewRunForm";
import { ProjectPanel } from "./components/ProjectPanel";
import { RunDetail } from "./components/RunDetail";
import { RunList } from "./components/RunList";
import { callDaemon } from "./daemon-api";

function toAction(notification: DaemonNotification): AppAction {
  if (notification.notification === "run-updated") return { type: "run-updated", run: notification.run };
  return { type: "run-event-received", runId: notification.runId, event: notification.event };
}

export function App() {
  const [state, dispatch] = useReducer(appReducer, INITIAL_APP_STATE);

  const reportError = useCallback((error: unknown) => {
    dispatch({ type: "error-raised", message: error instanceof Error ? error.message : String(error) });
  }, []);

  useEffect(() => {
    const unsubscribeStatus = window.agentFleet.onStatus((status) => dispatch({ type: "connection-changed", status }));
    const unsubscribeNotifications = window.agentFleet.onNotification((notification) => dispatch(toAction(notification)));
    window.agentFleet
      .getStatus()
      .then((status) => dispatch({ type: "connection-changed", status }))
      .catch(reportError);
    return () => {
      unsubscribeStatus();
      unsubscribeNotifications();
    };
  }, [reportError]);

  useEffect(() => {
    if (state.connectionStatus !== "connected") return;
    Promise.all([callDaemon("listProjects", {}), callDaemon("listRuns", {})])
      .then(([projects, runs]) => dispatch({ type: "snapshot-loaded", projects, runs }))
      .catch(reportError);
  }, [state.connectionStatus, reportError]);

  const addProject = async (repoPath: string) => {
    try {
      dispatch({ type: "project-added", project: await callDaemon("addProject", { repoPath }) });
    } catch (error) {
      reportError(error);
    }
  };

  const createRun = async (projectId: string, prompt: string) => {
    try {
      const run = await callDaemon("createRun", { projectId, prompt });
      dispatch({ type: "run-updated", run });
      dispatch({ type: "run-selected", runId: run.id, events: [] });
    } catch (error) {
      reportError(error);
    }
  };

  const selectRun = async (runId: string) => {
    try {
      dispatch({ type: "run-selected", runId, events: await callDaemon("getRunEvents", { runId }) });
    } catch (error) {
      reportError(error);
    }
  };

  const stopRun = async (runId: string) => {
    try {
      dispatch({ type: "run-updated", run: await callDaemon("stopRun", { runId }) });
    } catch (error) {
      reportError(error);
    }
  };

  const loadDiff = async (runId: string): Promise<string> => {
    try {
      return (await callDaemon("getRunDiff", { runId })).diff;
    } catch (error) {
      reportError(error);
      return "";
    }
  };

  const deleteWorktree = async (runId: string) => {
    if (!window.confirm("Delete this run's worktree? Uncommitted changes in it will be lost.")) return;
    try {
      const firstAttempt = await callDaemon("deleteRunWorktree", { runId, isUnmergedBranchConfirmed: false });
      if (firstAttempt.outcome === "deleted") return;
      const confirmation = `Branch ${firstAttempt.branch} has commits that are not merged. Delete the branch and its commits anyway?`;
      if (!window.confirm(confirmation)) return;
      await callDaemon("deleteRunWorktree", { runId, isUnmergedBranchConfirmed: true });
    } catch (error) {
      reportError(error);
    }
  };

  const selectedRun = state.runs.find((run) => run.id === state.selectedRunId);

  return (
    <div className="app">
      <header className="app-header">
        <h1>agent-fleet</h1>
        <span className={`connection connection-${state.connectionStatus}`} data-testid="connection-status">
          daemon {state.connectionStatus}
        </span>
        {state.connectionStatus === "disconnected" && (
          <button type="button" onClick={() => window.agentFleet.reconnect().catch(reportError)}>
            Reconnect
          </button>
        )}
      </header>
      {state.errorMessage && (
        <div className="error-banner" role="alert" data-testid="error-banner">
          <span>{state.errorMessage}</span>
          <button type="button" onClick={() => dispatch({ type: "error-dismissed" })}>
            Dismiss
          </button>
        </div>
      )}
      <div className="layout">
        <aside className="sidebar">
          <ProjectPanel projects={state.projects} onAddProject={addProject} />
          <NewRunForm projects={state.projects} onCreateRun={createRun} />
          <RunList
            runs={sortRunsNewestFirst(state.runs)}
            projects={state.projects}
            selectedRunId={state.selectedRunId}
            onSelectRun={selectRun}
          />
        </aside>
        <main className="content">
          {selectedRun ? (
            <RunDetail
              run={selectedRun}
              events={state.selectedRunEvents}
              onStopRun={stopRun}
              onLoadDiff={loadDiff}
              onDeleteWorktree={deleteWorktree}
            />
          ) : (
            <p className="muted placeholder">Select a run to see its progress.</p>
          )}
        </main>
      </div>
    </div>
  );
}
