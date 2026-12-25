import { useEffect, useState } from "react";
import type { Project, Run, RunEvent } from "@agent-fleet/shared";
import { formatElapsed } from "../console-model";
import { describeRunEvent, formatCost, resumeTimesOf } from "../format";
import { GatherBadge } from "./GatherBadge";
import { StatusBadge } from "./StatusBadge";

interface RunDetailProps {
  run: Run;
  project: Project | undefined;
  events: readonly RunEvent[];
  now: Date;
  onStopRun: (runId: string) => Promise<void>;
  onLoadDiff: (runId: string) => Promise<string>;
  onDeleteWorktree: (runId: string) => Promise<void>;
  onMergeRun: (runId: string) => Promise<void>;
  onClose: () => void;
}

const STOPPABLE_STATUSES: ReadonlySet<Run["status"]> = new Set(["queued", "running"]);

export function RunDetail({ run, project, events, now, onStopRun, onLoadDiff, onDeleteWorktree, onMergeRun, onClose }: RunDetailProps) {
  const [diff, setDiff] = useState<{ runId: string; text: string } | null>(null);
  const [isMerging, setIsMerging] = useState(false);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  const isStoppable = STOPPABLE_STATUSES.has(run.status);
  const canDeleteWorktree = !isStoppable && run.worktreePath !== null;
  const canGather = canDeleteWorktree && run.status === "succeeded" && (run.mergeState === null || run.mergeState === "needs-you");

  const merge = async () => {
    setIsMerging(true);
    await onMergeRun(run.id);
    setIsMerging(false);
  };
  const visibleDiff = diff?.runId === run.id ? diff.text : null;

  const showDiff = async () => {
    setDiff({ runId: run.id, text: await onLoadDiff(run.id) });
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="modal task-modal" role="dialog" aria-modal="true" aria-label={`Run ${run.id.slice(0, 8)}`} data-testid="run-detail" data-run-id={run.id}>
      <header className="task-modal-head">
        <div className="drawer-top">
          <span data-testid="run-detail-status">
            <StatusBadge status={run.status} />
            <GatherBadge run={run} />
          </span>
          <button type="button" className="ghost" onClick={onClose} aria-label="Close run details">
            Close
          </button>
        </div>
        <h3 className="task-title">
          {project?.name ?? "Run"} · <span className="mono">{run.id.slice(0, 8)}</span>
        </h3>
      </header>
      <div className="task-modal-body">
      <p className="drawer-prompt">{run.prompt}</p>
      {run.failureReason && <p className="failure">{run.failureReason}</p>}
      {run.goalRounds !== null && (
        <p className={`goal-line goal-${run.goalOutcome ?? "running"}`} data-testid="run-goal">
          🎯 {run.goalOutcome === "met" ? "Goal met" : run.goalOutcome === "not-met" ? "Goal not met" : "Goal loop running"} · {run.goalFeedbackCount}/{run.goalRounds} failed
          checks
          {run.goalOutcome !== "met" && run.goalFeedback && <span className="muted"> · last: {run.goalFeedback}</span>}
        </p>
      )}
      <dl className="facts">
        <dt>Project</dt>
        <dd>{project?.name ?? "unknown"}</dd>
        <dt>Time</dt>
        <dd className="mono">{formatElapsed(run, now)}</dd>
        {resumeTimesOf(run, now) && (
          <>
            <dt>Resumed</dt>
            <dd data-testid="run-resumed">{resumeTimesOf(run, now)}</dd>
          </>
        )}
        <dt>Cost</dt>
        <dd className="mono">{formatCost(run.totalCostUsd)}</dd>
        <dt>Denied</dt>
        <dd>{run.permissionDenialCount}</dd>
        <dt>Branch</dt>
        <dd className="mono">worktree-{run.worktreeName}</dd>
        {run.mergeNote && (
          <>
            <dt>Gather</dt>
            <dd className={run.mergeState === "needs-you" ? "failure" : "merged-text"} data-testid="gather-note">
              {run.mergeNote}
            </dd>
          </>
        )}
        {run.worktreePath && (
          <>
            <dt>Worktree</dt>
            <dd className="mono wrap">{run.worktreePath}</dd>
          </>
        )}
      </dl>
      <div className="actions">
        {canGather && (
          <button data-testid="merge-run-button" type="button" className="primary" disabled={isMerging} onClick={merge}>
            {isMerging ? "Gathering…" : run.mergeState === "needs-you" ? "Retry gather" : "Gather into branch"}
          </button>
        )}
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
      </div>
      {visibleDiff !== null && (
        <pre className="diff" data-testid="run-diff">
          {visibleDiff || "No changes."}
        </pre>
      )}
      <h3 className="section-title">Activity</h3>
      <ol className="timeline">
        {events.map((event, index) => (
          <li key={index} data-testid="run-event" className={`event event-${event.kind}`}>
            {describeRunEvent(event)}
          </li>
        ))}
        {events.length === 0 && <li className="muted">No activity yet.</li>}
      </ol>
      </div>
    </div>
    </div>
  );
}
