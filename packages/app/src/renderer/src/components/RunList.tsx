import type { Project, Run } from "@agent-fleet/shared";
import { formatCost } from "../format";

interface RunListProps {
  runs: readonly Run[];
  projects: readonly Project[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
}

const PROMPT_PREVIEW_LENGTH = 80;

function previewPrompt(prompt: string): string {
  return prompt.length <= PROMPT_PREVIEW_LENGTH ? prompt : `${prompt.slice(0, PROMPT_PREVIEW_LENGTH)}…`;
}

export function RunList({ runs, projects, selectedRunId, onSelectRun }: RunListProps) {
  const projectNameById = new Map(projects.map((project) => [project.id, project.name]));

  return (
    <section className="panel run-list-panel">
      <h2>Runs</h2>
      {runs.length === 0 && <p className="muted">No runs yet.</p>}
      <ul className="run-list">
        {runs.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              data-testid="run-item"
              data-run-id={run.id}
              data-status={run.status}
              className={run.id === selectedRunId ? "run-item selected" : "run-item"}
              onClick={() => onSelectRun(run.id)}
            >
              <span className={`status status-${run.status}`}>{run.status}</span>
              <span className="run-prompt">{previewPrompt(run.prompt)}</span>
              <span className="muted">
                {projectNameById.get(run.projectId) ?? "unknown project"} · {formatCost(run.totalCostUsd)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
