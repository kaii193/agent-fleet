import { useState } from "react";
import type { AgentProfile, Project, WorkerInfo, WorkerMode, WorkerSettings } from "@agent-fleet/shared";

interface WorkersViewProps {
  workers: readonly WorkerInfo[];
  projects: readonly Project[];
  agents: readonly AgentProfile[];
  now: Date;
  onSave: (settings: WorkerSettings) => Promise<void>;
  onRunNow: () => Promise<void>;
}

const MIN_INTERVAL = 1;
const MAX_INTERVAL = 1440;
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
  return { id: worker.id, isEnabled: worker.isEnabled, mode: worker.mode, projectIds: [...worker.projectIds], intervalMinutes: worker.intervalMinutes, agentId: worker.agentId };
}

function WorkerCard({ worker, projects, agents, now, onSave, onRunNow }: Omit<WorkersViewProps, "workers"> & { worker: WorkerInfo }) {
  const [draft, setDraft] = useState<WorkerSettings>(() => toSettings(worker));
  const [isBusy, setIsBusy] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const reviewAgents = agents.filter((agent) => agent.role === "review");
  const saved = toSettings(worker);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(saved);
  const isIntervalValid = Number.isInteger(draft.intervalMinutes) && draft.intervalMinutes >= MIN_INTERVAL && draft.intervalMinutes <= MAX_INTERVAL;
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
          <button type="button" data-testid="worker-configure" aria-expanded={isExpanded} onClick={() => setIsExpanded((value) => !value)}>
            {isExpanded ? "Close" : "Configure"}
          </button>
        </span>
      </header>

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
