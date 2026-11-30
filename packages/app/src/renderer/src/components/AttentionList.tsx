import type { Project, Run } from "@agent-fleet/shared";
import { summarizePrompt } from "../console-model";
import { STATUS_LABELS } from "./StatusBadge";

interface AttentionListProps {
  runs: readonly Run[];
  projects: readonly Project[];
  onSelectRun: (runId: string) => void;
}

export function AttentionList({ runs, projects, onSelectRun }: AttentionListProps) {
  if (runs.length === 0) return null;
  const projectNameById = new Map(projects.map((project) => [project.id, project.name]));

  return (
    <section className="attention">
      <h2>Needs you ({runs.length})</h2>
      <div className="attention-cards">
        {runs.map((run) => (
          <button type="button" key={run.id} className="attention-card" data-testid="attention-item" data-run-id={run.id} onClick={() => onSelectRun(run.id)}>
            <span className="muted">
              {projectNameById.get(run.projectId) ?? "unknown project"} · {run.mergeState === "needs-you" ? "Gather needs you" : STATUS_LABELS[run.status]}
            </span>
            <strong>{summarizePrompt(run.prompt)}</strong>
            {(run.mergeState === "needs-you" ? run.mergeNote : run.failureReason) && (
              <span className="run-card-reason">{run.mergeState === "needs-you" ? run.mergeNote : run.failureReason}</span>
            )}
            <span className="attention-action">See what happened →</span>
          </button>
        ))}
      </div>
    </section>
  );
}
