import { useState } from "react";
import type { AgentProfile, Project, Run, Task } from "@agent-fleet/shared";
import { agentNameFor, RUN_ROLE_LABELS } from "../active-agents";
import { groupRunsByTask, isRecentRun, summarizePrompt, type TaskRunGroup } from "../console-model";
import { formatCost } from "../format";

interface RunsTableProps {
  projects: readonly Project[];
  runs: readonly Run[];
  tasks: readonly Task[];
  agents: readonly AgentProfile[];
  selectedRunId: string | null;
  now: Date;
  onSelectRun: (runId: string) => void;
}

const ACTIVE_STATUSES = new Set<Run["status"]>(["running", "queued"]);
const STATUS_MARKS: Record<Run["status"], string> = { queued: "…", running: "●", succeeded: "✓", failed: "✗", stopped: "■", interrupted: "↻" };
const PULL_REQUEST_NUMBER_PATTERN = /pull request #(\d+)/;
const WORKER_TITLE = "PR Reviewer Worker";

function stepLabel(run: Run): string {
  if (run.role !== "pr-review") return RUN_ROLE_LABELS[run.role];
  const pullRequest = PULL_REQUEST_NUMBER_PATTERN.exec(run.prompt)?.[1];
  return pullRequest ? `PR #${pullRequest}` : "PR review";
}

function lastActivityOf(run: Run): string {
  return run.finishedAt ?? run.startedAt ?? run.createdAt;
}

function formatClock(iso: string, now: Date): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${time}`;
}

function formatDuration(run: Run, now: Date): string {
  if (!run.startedAt) return "waiting";
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now.getTime();
  const seconds = Math.max(0, Math.round((end - Date.parse(run.startedAt)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return run.finishedAt ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
}

interface Row {
  key: string;
  title: string;
  isFeature: boolean;
  repository: string;
  runs: Run[];
  last: Run;
  totalCostUsd: number;
  isActive: boolean;
}

function toRows(groups: readonly TaskRunGroup[], tasks: readonly Task[], projects: readonly Project[]): Row[] {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const repositoryOf = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  return groups
    .filter((group) => group.runs.length > 0)
    .map((group) => {
      const runs = [...group.runs].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const last = runs.reduce((latest, run) => (lastActivityOf(run) > lastActivityOf(latest) ? run : latest));
      const task = group.taskId ? taskById.get(group.taskId) : undefined;
      const title = group.isWorker ? WORKER_TITLE : task ? task.title : group.taskId ? "Deleted task" : `Quick run · ${summarizePrompt(last.prompt)}`;
      return {
        key: group.isWorker ? "worker:pr-review" : (group.taskId ?? last.id),
        title,
        isFeature: Boolean(task?.integrationBranch),
        repository: group.isWorker ? "workers" : repositoryOf(last.projectId),
        runs,
        last,
        totalCostUsd: group.totalCostUsd,
        isActive: runs.some((run) => ACTIVE_STATUSES.has(run.status)),
      };
    })
    .sort((left, right) => lastActivityOf(right.last).localeCompare(lastActivityOf(left.last)));
}

export function RunsTable({ projects, runs, tasks, agents, selectedRunId, now, onSelectRun }: RunsTableProps) {
  const [isShowingOlder, setIsShowingOlder] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const active = runs.filter((run) => ACTIVE_STATUSES.has(run.status)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const recent = runs.filter((run) => isRecentRun(run, now));
  const olderCount = runs.length - recent.length;
  const rows = toRows(groupRunsByTask(isShowingOlder ? runs : recent), tasks, projects);
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="runs-table" data-testid="runs-table">
      <section className="runs-now">
        <h3>
          Running now <span className="muted">({active.length})</span>
        </h3>
        {active.length === 0 ? (
          <p className="muted">No agent is working right now.</p>
        ) : (
          <ul>
            {active.map((run) => (
              <li key={run.id}>
                <button type="button" className={`runs-now-item${run.id === selectedRunId ? " selected" : ""}`} data-testid="run-item" data-status={run.status} onClick={() => onSelectRun(run.id)}>
                  <span className={`status-dot status-${run.status}`} aria-hidden="true" />
                  <strong>{agentNameFor(run, agentById)}</strong>
                  <span>{stepLabel(run)}</span>
                  <span className="muted runs-now-task">{run.role === "pr-review" ? WORKER_TITLE : run.taskId ? (taskById.get(run.taskId)?.title ?? "Deleted task") : summarizePrompt(run.prompt)}</span>
                  <span className="mono">{formatDuration(run, now)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3>
          {isShowingOlder ? "All runs" : "Last 24 hours"} <span className="muted">({rows.length} tasks)</span>
        </h3>
        {rows.length === 0 ? (
          <p className="muted">Nothing ran in the last 24 hours.</p>
        ) : (
          <table className="runs-grid">
            <thead>
              <tr>
                <th>Task</th>
                <th>Repository</th>
                <th>Last step</th>
                <th>At</th>
                <th className="number">Runs</th>
                <th className="number">Cost</th>
              </tr>
            </thead>
            {rows.map((row) => {
              const isExpanded = expanded.has(row.key);
              return (
                <tbody key={row.key} className={isExpanded ? "is-expanded" : undefined}>
                  <tr className="runs-row" data-testid="runs-row" aria-expanded={isExpanded} onClick={() => toggle(row.key)}>
                    <td>
                      <span className="runs-task">
                        <span className={`status-dot status-${row.isActive ? "running" : row.last.status}`} aria-hidden="true" />
                        <span className="runs-title" title={row.title}>
                          {row.title}
                        </span>
                        {row.isFeature && <span className="chip">Feature</span>}
                      </span>
                    </td>
                    <td className="mono">{row.repository}</td>
                    <td className={`status-text status-${row.last.status}`}>
                      {stepLabel(row.last)} {STATUS_MARKS[row.last.status]}
                    </td>
                    <td className="mono">{formatClock(lastActivityOf(row.last), now)}</td>
                    <td className="number mono">{row.runs.length}</td>
                    <td className="number mono">{formatCost(row.totalCostUsd)}</td>
                  </tr>
                  {isExpanded &&
                    row.runs.map((run) => (
                      <tr key={run.id} className={`runs-step${run.id === selectedRunId ? " selected" : ""}`} onClick={() => onSelectRun(run.id)}>
                        <td colSpan={2}>
                          <span className="mono runs-step-time">{formatClock(run.startedAt ?? run.createdAt, now)}</span> {stepLabel(run)} · {agentNameFor(run, agentById)}
                        </td>
                        <td className={`status-text status-${run.status}`}>
                          {run.status} {STATUS_MARKS[run.status]}
                        </td>
                        <td className="mono">{formatDuration(run, now)}</td>
                        <td colSpan={2} className="runs-step-note muted" title={run.failureReason ?? run.goalFeedback ?? ""}>
                          {run.failureReason ?? (run.goalOutcome === "not-met" ? `goal not met: ${run.goalFeedback ?? ""}` : "")}
                        </td>
                      </tr>
                    ))}
                </tbody>
              );
            })}
          </table>
        )}
        {olderCount > 0 && (
          <button type="button" className="ghost show-older" data-testid="show-older-runs" onClick={() => setIsShowingOlder(!isShowingOlder)}>
            {isShowingOlder ? "Only the last 24 hours" : `Show older runs (${olderCount})`}
          </button>
        )}
      </section>
    </div>
  );
}
