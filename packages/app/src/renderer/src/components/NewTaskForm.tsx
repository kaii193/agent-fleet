import { useEffect, useState, type FormEvent } from "react";
import type { Project, Workflow } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { ROLE_LABELS } from "./TeamView";

interface NewTaskFormProps {
  projects: readonly Project[];
  preferredProjectId: string | null;
  onCreateTask: (homeProjectId: string, workflowId: string, title: string, description: string) => Promise<boolean>;
  onError: (error: unknown) => void;
}

export function NewTaskForm({ projects, preferredProjectId, onCreateTask, onError }: NewTaskFormProps) {
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [chosenWorkflowId, setChosenWorkflowId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || preferredProjectId || projects[0]?.id || "";
  const workflowId = chosenWorkflowId || workflows[0]?.id || "";
  const workflow = workflows.find((candidate) => candidate.id === workflowId);

  useEffect(() => {
    callDaemon("listWorkflows", {}).then(setWorkflows).catch(onError);
  }, [onError]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    const isCreated = await onCreateTask(projectId, workflowId, title, description);
    setIsSubmitting(false);
    if (isCreated) {
      setTitle("");
      setDescription("");
    }
  };

  if (projects.length === 0) return <p className="muted">Add a repository first.</p>;

  return (
    <form className="new-run" onSubmit={submit}>
      <label htmlFor="task-workflow">Workflow</label>
      <select id="task-workflow" data-testid="task-workflow-select" value={workflowId} onChange={(event) => setChosenWorkflowId(event.target.value)}>
        {workflows.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}
          </option>
        ))}
      </select>
      {workflow && (
        <p className="muted">
          {workflow.steps.map((step) => `${ROLE_LABELS[step.role]}${step.waitForApproval ? " (waits for you)" : ""}`).join(" → ")} → Gather
        </p>
      )}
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
        <button className="primary" type="submit" data-testid="create-task-button" disabled={isSubmitting || !title.trim() || !workflowId}>
          Start task
        </button>
      </div>
    </form>
  );
}
