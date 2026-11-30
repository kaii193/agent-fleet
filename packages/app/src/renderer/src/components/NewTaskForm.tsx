import { useEffect, useState, type FormEvent } from "react";
import type { Project, TaskGoal, Workflow } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { ROLE_LABELS } from "./TeamView";

export interface TaskDraft {
  homeProjectId: string;
  workflowId: string | null;
  title: string;
  description: string;
  goal: TaskGoal | null;
  review: boolean;
}

interface NewTaskFormProps {
  projects: readonly Project[];
  preferredProjectId: string | null;
  onCreateTask: (draft: TaskDraft) => Promise<boolean>;
  onError: (error: unknown) => void;
}

type TaskMode = "workflow" | "goal";

const DEFAULT_GOAL_ROUNDS = 9;
const MAX_GOAL_ROUNDS = 30;

export function NewTaskForm({ projects, preferredProjectId, onCreateTask, onError }: NewTaskFormProps) {
  const [mode, setMode] = useState<TaskMode>("workflow");
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [chosenWorkflowId, setChosenWorkflowId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [goal, setGoal] = useState("");
  const [rounds, setRounds] = useState(DEFAULT_GOAL_ROUNDS);
  const [isReviewed, setIsReviewed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || preferredProjectId || projects[0]?.id || "";
  const workflowId = chosenWorkflowId || workflows[0]?.id || "";
  const workflow = workflows.find((candidate) => candidate.id === workflowId);
  const isGoalMode = mode === "goal";
  const canSubmit = Boolean(title.trim()) && (isGoalMode ? Boolean(goal.trim()) : Boolean(workflowId));

  useEffect(() => {
    callDaemon("listWorkflows", {}).then(setWorkflows).catch(onError);
  }, [onError]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    const isCreated = await onCreateTask({
      homeProjectId: projectId,
      workflowId: isGoalMode ? null : workflowId,
      title,
      description,
      goal: goal.trim() ? { condition: goal.trim(), rounds } : null,
      review: isGoalMode && isReviewed,
    });
    setIsSubmitting(false);
    if (!isCreated) return;
    setTitle("");
    setDescription("");
    setGoal("");
  };

  if (projects.length === 0) return <p className="muted">Add a repository first.</p>;

  return (
    <form className="new-run" onSubmit={submit}>
      <div className="tabs mode-switch" role="tablist">
        <button type="button" role="tab" aria-selected={!isGoalMode} className={isGoalMode ? undefined : "on"} data-testid="task-mode-workflow" onClick={() => setMode("workflow")}>
          Workflow
        </button>
        <button type="button" role="tab" aria-selected={isGoalMode} className={isGoalMode ? "on" : undefined} data-testid="task-mode-goal" onClick={() => setMode("goal")}>
          Goal only
        </button>
      </div>
      <label htmlFor="task-project">Main repository</label>
      <select id="task-project" data-testid="task-project-select" value={projectId} onChange={(event) => setChosenProjectId(event.target.value)}>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      {!isGoalMode && (
        <>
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
        </>
      )}
      <label htmlFor="task-title">Title</label>
      <input id="task-title" data-testid="task-title-input" autoFocus placeholder="e.g. Add saved-search alerts" value={title} onChange={(event) => setTitle(event.target.value)} />
      <label htmlFor="task-description">What should be done</label>
      <textarea
        id="task-description"
        data-testid="task-description-input"
        rows={4}
        placeholder="Describe the outcome, constraints, and anything the agents should know."
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <label htmlFor="task-goal">
        Goal {isGoalMode ? "" : <span className="muted">(optional; otherwise the developer loops on the plan's acceptance criteria)</span>}
      </label>
      <textarea
        id="task-goal"
        data-testid="task-goal-input"
        rows={2}
        placeholder="Checkable evidence, e.g. `pnpm test -- search` passes and `pnpm lint` reports no errors"
        value={goal}
        onChange={(event) => setGoal(event.target.value)}
      />
      {goal.trim() && (
        <label className="inline">
          Give up after
          <input
            type="number"
            className="rounds-input"
            data-testid="task-goal-rounds"
            min={1}
            max={MAX_GOAL_ROUNDS}
            value={rounds}
            onChange={(event) => setRounds(Math.min(MAX_GOAL_ROUNDS, Math.max(1, Number(event.target.value) || DEFAULT_GOAL_ROUNDS)))}
          />
          failed checks
        </label>
      )}
      {isGoalMode && (
        <label className="inline">
          <input type="checkbox" data-testid="task-goal-review" checked={isReviewed} onChange={(event) => setIsReviewed(event.target.checked)} />
          Review before gathering
        </label>
      )}
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="create-task-button" disabled={isSubmitting || !canSubmit}>
          Start task
        </button>
      </div>
    </form>
  );
}
