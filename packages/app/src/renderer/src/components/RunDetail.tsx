import { useState } from "react";
import type { Run, RunEvent } from "@agent-fleet/shared";
import { describeRunEvent, formatCost } from "../format";

interface RunDetailProps {
  run: Run;
  events: readonly RunEvent[];
  onStopRun: (runId: string) => Promise<void>;
  onLoadDiff: (runId: string) => Promise<string>;
  onDeleteWorktree: (runId: string) => Promise<void>;
}

const STOPPABLE_STATUSES: ReadonlySet<Run["status"]> = new Set(["queued", "running"]);

export function RunDetail({ run, events, onStopRun, onLoadDiff, onDeleteWorktree }: RunDetailProps) {
  const [diff, setDiff] = useState<{ runId: string; text: string } | null>(null);
  const isStoppable = STOPPABLE_STATUSES.has(run.status);
  const canDeleteWorktree = !isStoppable && run.worktreePath !== null;
  const visibleDiff = diff?.runId === run.id ? diff.text : null;

  const showDiff = async () => {
    setDiff({ runId: run.id, text: await onLoadDiff(run.id) });
  };

  return (
    <section className="run-detail" data-testid="run-detail" data-run-id={run.id}>
      <header className="run-detail-header">
        <span className={`status status-${run.status}`} data-testid="run-detail-status">
          {run.status}
        </span>
        <span>{formatCost(run.totalCostUsd)}</span>
        <span>{run.permissionDenialCount} denied</span>
        {isStoppable && (
          <button data-testid="stop-run-button" type="button" onClick={() => onStopRun(run.id)}>
            Stop
          </button>
        )}
        <button data-testid="show-diff-button" type="button" disabled={!run.worktreePath} onClick={showDiff}>
          Show diff
        </button>
        {canDeleteWorktree && (
          <button data-testid="delete-worktree-button" type="button" onClick={() => onDeleteWorktree(run.id)}>
            Delete worktree
          </button>
        )}
      </header>
      <p className="run-detail-prompt">{run.prompt}</p>
      {run.failureReason && <p className="failure">{run.failureReason}</p>}
      {run.worktreePath && <p className="muted">Worktree: {run.worktreePath}</p>}
      {visibleDiff !== null && (
        <pre className="diff" data-testid="run-diff">
          {visibleDiff || "No changes."}
        </pre>
      )}
      <ol className="event-log">
        {events.map((event, index) => (
          <li key={index} data-testid="run-event" className={`event event-${event.kind}`}>
            {describeRunEvent(event)}
          </li>
        ))}
      </ol>
    </section>
  );
}
