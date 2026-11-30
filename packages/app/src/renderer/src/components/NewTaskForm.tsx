import { useState, type FormEvent } from "react";
import type { Project } from "@agent-fleet/shared";

interface NewTaskFormProps {
  projects: readonly Project[];
  preferredProjectId: string | null;
  onCreateTask: (homeProjectId: string, title: string, description: string) => Promise<boolean>;
}

export function NewTaskForm({ projects, preferredProjectId, onCreateTask }: NewTaskFormProps) {
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || preferredProjectId || projects[0]?.id || "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    const isCreated = await onCreateTask(projectId, title, description);
    setIsSubmitting(false);
    if (isCreated) {
      setTitle("");
      setDescription("");
    }
  };

  if (projects.length === 0) return <p className="muted">Add a repository first.</p>;

  return (
    <form className="new-run" onSubmit={submit}>
      <p className="muted">
        A planner writes a plan for you to approve. After approval, one developer agent works in each repository that needs changes, in the planned order,
        then a reviewer checks everything and the work is gathered into a branch.
      </p>
      <label htmlFor="task-project">Main repository</label>
      <select id="task-project" data-testid="task-project-select" value={projectId} onChange={(event) => setChosenProjectId(event.target.value)}>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      <label htmlFor="task-title">Title</label>
      <input id="task-title" data-testid="task-title-input" autoFocus placeholder="e.g. Add saved-search alerts" value={title} onChange={(event) => setTitle(event.target.value)} />
      <label htmlFor="task-description">What should be done</label>
      <textarea
        id="task-description"
        data-testid="task-description-input"
        rows={6}
        placeholder="Describe the outcome, constraints, and anything the planner should know."
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="create-task-button" disabled={isSubmitting || !title.trim()}>
          Start planning
        </button>
      </div>
    </form>
  );
}
