import { useState, type FormEvent } from "react";
import type { Project, Run } from "@agent-fleet/shared";
import { countRunsByStatus } from "../console-model";

interface ProjectRailProps {
  projects: readonly Project[];
  runs: readonly Run[];
  projectFilterId: string | null;
  onFilterChange: (projectId: string | null) => void;
  onAddProject: (repoPath: string) => Promise<void>;
}

function RunPips({ runs }: { runs: readonly Run[] }) {
  const counts = countRunsByStatus(runs);
  return (
    <span className="pips">
      {counts.failed > 0 && <span className="pip pip-failed">{counts.failed}</span>}
      {counts.running > 0 && <span className="pip pip-running">{counts.running}</span>}
    </span>
  );
}

export function ProjectRail({ projects, runs, projectFilterId, onFilterChange, onAddProject }: ProjectRailProps) {
  const [repoPath, setRepoPath] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    try {
      await onAddProject(repoPath);
      setRepoPath("");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <nav className="rail">
      <div className="brand">agent-fleet</div>
      <button type="button" className={projectFilterId === null ? "rail-item on" : "rail-item"} onClick={() => onFilterChange(null)}>
        <span>All projects</span>
        <RunPips runs={runs} />
      </button>
      {projects.map((project) => (
        <button
          type="button"
          key={project.id}
          data-testid="project-item"
          title={project.repoPath}
          className={projectFilterId === project.id ? "rail-item on" : "rail-item"}
          onClick={() => onFilterChange(project.id)}
        >
          <span>{project.name}</span>
          <RunPips runs={runs.filter((run) => run.projectId === project.id)} />
        </button>
      ))}
      <form className="rail-form" onSubmit={handleSubmit}>
        <label htmlFor="repo-path">Add a git repository</label>
        <input
          id="repo-path"
          data-testid="repo-path-input"
          placeholder="C:\path\to\repo"
          value={repoPath}
          onChange={(event) => setRepoPath(event.target.value)}
        />
        <button data-testid="add-project-button" type="submit" disabled={isSubmitting || !repoPath.trim()}>
          Add project
        </button>
      </form>
    </nav>
  );
}
