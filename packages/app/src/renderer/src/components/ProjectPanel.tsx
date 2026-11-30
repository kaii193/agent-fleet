import { useState, type FormEvent } from "react";
import type { Project } from "@agent-fleet/shared";

interface ProjectPanelProps {
  projects: readonly Project[];
  onAddProject: (repoPath: string) => Promise<void>;
}

export function ProjectPanel({ projects, onAddProject }: ProjectPanelProps) {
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
    <section className="panel">
      <h2>Projects</h2>
      <ul className="project-list">
        {projects.map((project) => (
          <li key={project.id} data-testid="project-item" title={project.repoPath}>
            <strong>{project.name}</strong>
            <span className="muted">{project.repoPath}</span>
          </li>
        ))}
      </ul>
      <form className="inline-form" onSubmit={handleSubmit}>
        <input
          data-testid="repo-path-input"
          placeholder="C:\path\to\git\repo"
          value={repoPath}
          onChange={(event) => setRepoPath(event.target.value)}
        />
        <button data-testid="add-project-button" type="submit" disabled={isSubmitting || !repoPath.trim()}>
          Add
        </button>
      </form>
    </section>
  );
}
