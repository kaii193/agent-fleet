import { useEffect, useState } from "react";
import type { AgentProfile, Project, WorkerActivity, WorkerActivityKind, WorkerInfo, WorkerMode, WorkerSettings } from "@agent-fleet/shared";

interface WorkersViewProps {
  workers: readonly WorkerInfo[];
  projects: readonly Project[];
  agents: readonly AgentProfile[];
  now: Date;
  onSave: (settings: WorkerSettings) => Promise<void>;
  onRunNow: () => Promise<void>;
  onLoadActivity: (id: string) => Promise<WorkerActivity[]>;
  maxSlots: number;
}

const MIN_INTERVAL = 1;
const MAX_INTERVAL = 1440;
const ACTIVITY_REFRESH_MS = 10_000;
const ACTIVITY_LABELS: Record<WorkerActivityKind, string> = {
  check: "Checked",
  "review-started": "Review started",
  "review-finished": "Review finished",
  merged: "Merged",
  "merge-failed": "Merge failed",
  "fix-task-created": "Fix task created",
  "needs-person": "Needs you",
};
const MODE_LABELS: Record<WorkerMode, string> = {
  shadow: "Shadow: review and say what it would do",
  merge: "Merge: squash-merge what passes",
};

function repositoryName(project: Project): string {
  return project.repoPath.split(/[\\/]/).pop() ?? project.name;
}

function describeLastCheck(iso: string | null, now: Date): string {
  if (!iso) return "not checked since the daemon started";
  const minutes = Math.round((now.getTime() - Date.parse(iso)) / 60_000);
  return minutes < 1 ? "checked just now" : `checked ${minutes} min ago`;
}

function toSettings(worker: WorkerInfo): WorkerSettings {
  return { id: worker.id, isEnabled: worker.isEnabled, mode: worker.mode, projectIds: [...worker.projectIds], intervalMinutes: worker.intervalMinutes, agentId: worker.agentId, maxParallelReviews: worker.maxParallelReviews };
}

function formatElapsed(startedAt: string | null, now: Date): string {
  if (!startedAt) return "queued";
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(startedAt)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatTime(iso: string, now: Date): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${time}`;
}

function ActivityLog({ workerId, now, version, onLoadActivity }: { workerId: string; now: Date; version: string; onLoadActivity: (id: string) => Promise<WorkerActivity[]> }) {
  const [entries, setEntries] = useState<WorkerActivity[] | null>(null);
  useEffect(() => {
    let isCurrent = true;
    const load = () =>
      onLoadActivity(workerId).then((loaded) => {
        if (isCurrent) setEntries(loaded);
      });
    void load();
    const timer = setInterval(() => void load(), ACTIVITY_REFRESH_MS);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [workerId, version, onLoadActivity]);
  if (!entries) return <p className="muted">Loading activity…</p>;
  if (entries.length === 0) return <p className="muted">No activity yet.</p>;
  return (
    <div className="scroll worker-activity">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Event</th>
            <th>Pull request</th>
            <th>Detail</th>
            <th>Took</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={`${entry.at}-${entry.kind}-${entry.pullRequest ?? ""}`} className={`activity-${entry.kind}`}>
              <td className="mono">{formatTime(entry.at, now)}</td>
              <td>{ACTIVITY_LABELS[entry.kind]}</td>
              <td>
                {entry.url ? (
                  <a href={entry.url} target="_blank" rel="noreferrer">
                    {entry.pullRequest}
                  </a>
                ) : (
                  (entry.pullRequest ?? "—")
                )}
              </td>
              <td className="activity-detail">{entry.detail}</td>
              <td className="mono">{entry.durationMs === null ? "" : `${Math.round(entry.durationMs / 1000)}s`}</td>
              <td className="mono">{entry.costUsd === null ? "" : `$${entry.costUsd.toFixed(2)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WorkerCard({ worker, projects, agents, now, onSave, onRunNow, onLoadActivity, maxSlots }: Omit<WorkersViewProps, "workers"> & { worker: WorkerInfo }) {
  const [draft, setDraft] = useState<WorkerSettings>(() => toSettings(worker));
  const [isBusy, setIsBusy] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isShowingActivity, setIsShowingActivity] = useState(false);
  const reviewAgents = agents.filter((agent) => agent.role === "review");
  const saved = toSettings(worker);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(saved);
  const isIntervalValid =
    Number.isInteger(draft.intervalMinutes) && draft.intervalMinutes >= MIN_INTERVAL && draft.intervalMinutes <= MAX_INTERVAL && Number.isInteger(draft.maxParallelReviews) && draft.maxParallelReviews >= 1 && draft.maxParallelReviews <= maxSlots;
  const toggleProject = (projectId: string) =>
    setDraft((current) => ({
      ...current,
      projectIds: current.projectIds.includes(projectId) ? current.projectIds.filter((id) => id !== projectId) : [...current.projectIds, projectId],
    }));
  const act = async (action: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await action();
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <article className="worker-card" data-testid="worker-card">
      <header className="worker-head">
        <span className="role-tag role-worker">{worker.team}</span>
        <strong>{worker.name}</strong>
        <span className={`chip ${worker.isEnabled ? "worker-on" : "worker-off"}`}>{worker.isEnabled ? "On" : "Off"}</span>
        <span className={`chip worker-mode-${worker.mode}`}>{worker.mode === "merge" ? "Merge mode" : "Shadow mode"}</span>
        <span className="muted worker-summary">
          {worker.projectIds.length > 0 ? worker.projectIds.map((id) => projects.find((project) => project.id === id)).filter((project): project is Project => Boolean(project)).map(repositoryName).join(", ") : "no repository"} · every {worker.intervalMinutes} min · {describeLastCheck(worker.lastCheckedAt, now)}
        </span>
        <span className="worker-head-actions">
          <button type="button" data-testid="worker-run-now" disabled={isBusy} onClick={() => act(onRunNow)}>
            Run now
          </button>
          <button type="button" data-testid="worker-activity" aria-expanded={isShowingActivity} onClick={() => setIsShowingActivity((value) => !value)}>
            {isShowingActivity ? "Hide activity" : "Activity"}
          </button>
          <button type="button" data-testid="worker-configure" aria-expanded={isExpanded} onClick={() => setIsExpanded((value) => !value)}>
            {isExpanded ? "Close" : "Configure"}
          </button>
        </span>
      </header>
      <p className="worker-running" data-testid="worker-running">
        {worker.activeReviews.length === 0
          ? `Idle · up to ${worker.maxParallelReviews} review(s) at a time`
          : `Reviewing now (${worker.activeReviews.length}/${worker.maxParallelReviews}): ${worker.activeReviews.map((review) => `${review.pullRequest} · ${formatElapsed(review.startedAt, now)}`).join(", ")}`}
      </p>
      {isShowingActivity && <ActivityLog workerId={worker.id} now={now} version={`${worker.lastCheckedAt ?? ""}:${worker.activeReviews.length}`} onLoadActivity={onLoadActivity} />}

      {isExpanded && (
        <>
          <p className="muted">{worker.description}</p>
          <div className="worker-form">
            <label className="worker-field inline">
              <input type="checkbox" checked={draft.isEnabled} onChange={(event) => setDraft({ ...draft, isEnabled: event.target.checked })} />
              Runs on its own schedule
            </label>

            <fieldset className="worker-field">
              <legend>Mode</legend>
              {(Object.keys(MODE_LABELS) as WorkerMode[]).map((mode) => (
                <label key={mode} className="inline">
                  <input type="radio" name={`${worker.id}-mode`} checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode })} />
                  {MODE_LABELS[mode]}
                </label>
              ))}
            </fieldset>

            <fieldset className="worker-field">
              <legend>Repositories it watches</legend>
              {projects.map((project) => (
                <label key={project.id} className="inline">
                  <input type="checkbox" checked={draft.projectIds.includes(project.id)} onChange={() => toggleProject(project.id)} />
                  <span className="mono">{repositoryName(project)}</span>
                </label>
              ))}
            </fieldset>

            <label className="worker-field">
              <span>Check every (minutes)</span>
              <input
                type="number"
                min={MIN_INTERVAL}
                max={MAX_INTERVAL}
                value={draft.intervalMinutes}
                onChange={(event) => setDraft({ ...draft, intervalMinutes: Number(event.target.value) })}
              />
            </label>

            <label className="worker-field">
              <span>Parallel reviews (1–{maxSlots}; shares slots with tasks)</span>
              <input type="number" min={1} max={maxSlots} value={draft.maxParallelReviews} onChange={(event) => setDraft({ ...draft, maxParallelReviews: Number(event.target.value) })} />
            </label>

            <label className="worker-field">
              <span>Reviews with</span>
              <select value={draft.agentId ?? ""} onChange={(event) => setDraft({ ...draft, agentId: event.target.value || null })}>
                <option value="">Default reviewer</option>
                {reviewAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                    {agent.model ? ` (${agent.model})` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {draft.mode === "merge" && draft.projectIds.length > 0 && (
            <p className="worker-warning">
              It will squash-merge, without asking, pull requests in {draft.projectIds.map((id) => projects.find((project) => project.id === id)).filter(Boolean).map((project) => repositoryName(project as Project)).join(", ")} whose review is clear and whose CI passed or did not run.
            </p>
          )}

          <div className="actions">
            <button type="button" className="primary" data-testid="worker-save" disabled={!isChanged || !isIntervalValid || isBusy} onClick={() => act(() => onSave(draft))}>
              Save
            </button>
            <button type="button" disabled={!isChanged || isBusy} onClick={() => setDraft(saved)}>
              Undo changes
            </button>
          </div>
        </>
      )}
    </article>
  );
}

export function WorkersView({ workers, ...rest }: WorkersViewProps) {
  if (workers.length === 0) return <p className="muted empty">No worker is available in this daemon.</p>;
  return (
    <div className="workers" data-testid="workers-view">
      <p className="muted">Workers run on their own schedule, outside the task flow. Changes apply at once; no restart is needed.</p>
      {workers.map((worker) => (
        <WorkerCard key={`${worker.id}:${JSON.stringify(toSettings(worker))}`} worker={worker} {...rest} />
      ))}
    </div>
  );
}
