import { useCallback, useEffect, useReducer, useState } from "react";
import type { DaemonNotification } from "@agent-fleet/shared";
import { appReducer, INITIAL_APP_STATE, type AppAction } from "./app-state";
import { AttentionList } from "./components/AttentionList";
import { NewRunForm } from "./components/NewRunForm";
import { ProjectLanes } from "./components/ProjectLanes";
import { ProjectRail } from "./components/ProjectRail";
import { RunDetail } from "./components/RunDetail";
import { StatsBar } from "./components/StatsBar";
import { selectAttentionRuns } from "./console-model";
import { callDaemon } from "./daemon-api";

const CLOCK_TICK_MS = 15_000;

function toAction(notification: DaemonNotification): AppAction {
  if (notification.notification === "run-updated") return { type: "run-updated", run: notification.run };
  return { type: "run-event-received", runId: notification.runId, event: notification.event };
}

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function App() {
  const [state, dispatch] = useReducer(appReducer, INITIAL_APP_STATE);
  const now = useNow();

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
    Promise.all([callDaemon("listProjects", {}), callDaemon("listRuns", {}), callDaemon("getDaemonInfo", {})])
      .then(([projects, runs, daemonInfo]) => dispatch({ type: "snapshot-loaded", projects, runs, daemonInfo }))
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

  const filteredProject = state.projects.find((project) => project.id === state.projectFilterId);
  const visibleProjects = filteredProject ? [filteredProject] : state.projects;
  const visibleRuns = filteredProject ? state.runs.filter((run) => run.projectId === filteredProject.id) : state.runs;
  const runningEverywhere = state.runs.filter((run) => run.status === "running").length;
  const selectedRun = state.runs.find((run) => run.id === state.selectedRunId);

  return (
    <div className="app">
      <ProjectRail
        projects={state.projects}
        runs={state.runs}
        projectFilterId={state.projectFilterId}
        onFilterChange={(projectId) => dispatch({ type: "project-filter-changed", projectId })}
        onAddProject={addProject}
      />
      <section className="main">
        <header className="top">
          <h1>{filteredProject?.name ?? "All projects"}</h1>
          <StatsBar runs={visibleRuns} runningEverywhere={runningEverywhere} maxConcurrentRuns={state.daemonInfo?.maxConcurrentRuns ?? null} />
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
        <div className={selectedRun ? "body with-drawer" : "body"}>
          <div className="board">
            <NewRunForm projects={state.projects} preferredProjectId={state.projectFilterId} onCreateRun={createRun} />
            <AttentionList runs={selectAttentionRuns(visibleRuns, now)} projects={state.projects} onSelectRun={selectRun} />
            <ProjectLanes projects={visibleProjects} runs={visibleRuns} selectedRunId={state.selectedRunId} now={now} onSelectRun={selectRun} />
          </div>
          {selectedRun && (
            <RunDetail
              run={selectedRun}
              project={state.projects.find((project) => project.id === selectedRun.projectId)}
              events={state.selectedRunEvents}
              now={now}
              onStopRun={stopRun}
              onLoadDiff={loadDiff}
              onDeleteWorktree={deleteWorktree}
              onClose={() => dispatch({ type: "run-deselected" })}
            />
          )}
        </div>
      </section>
    </div>
  );
}
