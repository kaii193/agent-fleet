import { useCallback, useEffect, useState } from "react";
import type { SweepReport, SweepTaskNote } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";

interface SweepPanelProps {
  onError: (error: unknown) => void;
}

const REFRESH_MS = 60_000;

function formatHours(hours: number): string {
  return hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`;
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

function summarize(report: SweepReport): string {
  const parts = [
    [report.stoppedRuns.length, "stopped"],
    [report.retriedTasks.length, "retried"],
    [report.blockedTasks.length, "blocked"],
    [report.waitingTasks.length, "waiting for you"],
    [report.stalePullRequests.length, "PRs to look at"],
    [report.errors.length, "errors"],
  ] as const;
  const found = parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  return found.length > 0 ? found.join(" · ") : "all clear";
}

export function SweepPanel({ onError }: SweepPanelProps) {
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

  return (
    <section className="sweep-panel" data-testid="sweep-panel">
      <div className="sweep-head">
        <span>
          <strong>Sweep</strong>{" "}
          <span className="muted" data-testid="sweep-summary">
            {report ? `${new Date(report.finishedAt).toLocaleTimeString()} · ${summarize(report)}` : "not run yet"}
          </span>
        </span>
        <span className="sweep-actions">
          {report && (
            <button type="button" className="ghost" onClick={() => setIsOpen(!isOpen)}>
              {isOpen ? "Hide" : "Details"}
            </button>
          )}
          <button type="button" data-testid="sweep-now" disabled={isSweeping} onClick={sweepNow}>
            {isSweeping ? "Sweeping…" : "Sweep now"}
          </button>
        </span>
      </div>
      {report && isOpen && (
        <div className="sweep-body">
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
      )}
    </section>
  );
}
