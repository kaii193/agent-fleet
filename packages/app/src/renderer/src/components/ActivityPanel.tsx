import { useCallback, useEffect, useState } from "react";
import type { SweepReport, SweepTaskNote } from "@agent-fleet/shared";
import type { ActiveAgent } from "../active-agents";
import { callDaemon } from "../daemon-api";
import { formatClock } from "../format";
import { ActiveAgentList } from "./ActiveAgents";

interface ActivityPanelProps {
  agents: readonly ActiveAgent[];
  pausedUntil: string | null;
  maxConcurrentRuns: number | null;
  now: Date;
  onSelectRun: (runId: string) => void;
  onResumeNow: () => void;
  onError: (error: unknown) => void;
}

const REFRESH_MS = 60_000;

function formatHours(hours: number): string {
  return hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`;
}

function summarize(report: SweepReport): string {
  const parts = [
    [report.stoppedRuns.length, "stopped"],
    [report.retriedTasks.length, "retried"],
    [report.blockedTasks.length, "blocked"],
    [report.waitingTasks.length, "waiting for you"],
    [report.stalePullRequests.length, "PRs to look at"],
  ] as const;
  const found = parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  const isAllClear = found.length === 0 && report.errors.length === 0;
  return [formatClock(report.finishedAt), ...(isAllClear ? ["all clear"] : found)].join(" · ");
}

function describeErrors(errors: readonly string[]): string {
  const heading = errors.length === 1 ? "Sweep error" : `${errors.length} sweep errors`;
  return `${heading}: ${errors[0]}`;
}

function NoteList({ title, notes }: { title: string; notes: readonly SweepTaskNote[] }) {
  if (notes.length === 0) return null;
  return (
    <div>
      <h3>{title}</h3>
      <ul>
        {notes.map((note) => (
          <li key={note.taskId}>
            <strong>{note.title}</strong> <span className="muted">· {note.note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SweepDetails({ report }: { report: SweepReport }) {
  return (
    <div className="sweep-body" data-testid="sweep-details">
      {report.stoppedRuns.length > 0 && (
        <div>
          <h3>Stopped runs</h3>
          <ul>
            {report.stoppedRuns.map((run) => (
              <li key={run.runId}>
                <strong>{run.title}</strong> <span className="muted">· no activity for {run.idleMinutes} min</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <NoteList title="Retried" notes={report.retriedTasks} />
      <NoteList title="Blocked" notes={report.blockedTasks} />
      <NoteList title="Waiting for you" notes={report.waitingTasks} />
      {report.stalePullRequests.length > 0 && (
        <div>
          <h3>Pull requests to look at</h3>
          <ul>
            {report.stalePullRequests.map((pr) => (
              <li key={pr.prUrl}>
                <a href={pr.prUrl} target="_blank" rel="noreferrer">
                  {pr.title}
                </a>{" "}
                <span className="muted">
                  · open {formatHours(pr.ageHours)} · checks {pr.checks}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.errors.length > 0 && (
        <div>
          <h3>Sweep errors</h3>
          <ul>
            {report.errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}
      {report.reportPath && <p className="muted">Saved to {report.reportPath}</p>}
    </div>
  );
}

export function ActivityPanel({ agents, pausedUntil, maxConcurrentRuns, now, onSelectRun, onResumeNow, onError }: ActivityPanelProps) {
  const [report, setReport] = useState<SweepReport | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isSweeping, setIsSweeping] = useState(false);

  const load = useCallback(() => {
    callDaemon("getSweepReport", {}).then(setReport, onError);
  }, [onError]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const sweepNow = () => {
    setIsSweeping(true);
    callDaemon("runSweep", {})
      .then(setReport, onError)
      .finally(() => setIsSweeping(false));
  };

  const usedSlots = agents.filter((agent) => agent.status === "running" && agent.role !== "pr-review").length;
  const errors = report?.errors ?? [];

  return (
    <section className="activity-panel" data-testid="activity-panel">
      <button type="button" className="activity-line" aria-expanded={isOpen} data-testid="activity-toggle" onClick={() => setIsOpen(!isOpen)}>
        <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
        <span className="activity-running">
          <strong>Running now</strong>{" "}
          <span className="muted">
            {usedSlots} of {maxConcurrentRuns ?? "?"} task slots
          </span>
        </span>
        <span className="activity-sweep">
          <strong>Sweep</strong>{" "}
          <span className="muted" data-testid="sweep-summary">
            {report ? summarize(report) : "not run yet"}
          </span>
        </span>
        {pausedUntil && (
          <span className="activity-paused" data-testid="activity-paused">
            Paused until {formatClock(pausedUntil)}: Claude usage limit
          </span>
        )}
        {errors.length > 0 && (
          <span className="activity-error" data-testid="activity-sweep-error" title={errors.join("\n")}>
            {describeErrors(errors)}
          </span>
        )}
      </button>
      {isOpen && (
        <div className="activity-body" data-testid="activity-body">
          {pausedUntil && (
            <p className="paused-banner" data-testid="paused-banner">
              Paused: the Claude usage limit was reached. Agents start again at {formatClock(pausedUntil)}; queued and interrupted work resumes from where it stopped.{" "}
              <button type="button" className="ghost" data-testid="resume-now" title="Đã nạp thêm credit? Chạy lại ngay; nếu vẫn hết hạn mức, Agent Fleet tự tạm dừng lại" onClick={onResumeNow}>
                Chạy lại ngay
              </button>
            </p>
          )}
          <ActiveAgentList agents={agents} now={now} onSelectRun={onSelectRun} />
          <div className="sweep-head">
            <strong>Sweep</strong>
            <button type="button" data-testid="sweep-now" disabled={isSweeping} onClick={sweepNow}>
              {isSweeping ? "Sweeping…" : "Sweep now"}
            </button>
          </div>
          {report ? <SweepDetails report={report} /> : <p className="muted active-agents-empty">The sweep has not run yet.</p>}
        </div>
      )}
    </section>
  );
}
