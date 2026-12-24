import { useEffect, useState, type FormEvent } from "react";
import type { CreateTaskParams, Project, Task, TaskPriority, TaskRisk, Workflow } from "@agent-fleet/shared";
import { isDoneForDependents } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { ROLE_LABELS } from "./TeamView";

export type TaskDraft = CreateTaskParams;

interface NewTaskFormProps {
  projects: readonly Project[];
  tasks: readonly Task[];
  preferredProjectId: string | null;
  onCreateTask: (draft: TaskDraft) => Promise<boolean>;
  onError: (error: unknown) => void;
}

type ModeChoice = "auto" | "workflow" | "goal-only";

const DEFAULT_GOAL_ROUNDS = 9;
const MAX_GOAL_ROUNDS = 30;
const PRIORITIES: readonly TaskPriority[] = ["P0", "P1", "P2", "P3"];
const RISKS: readonly TaskRisk[] = ["low", "medium", "high"];
const MODE_CHOICES: readonly ModeChoice[] = ["auto", "workflow", "goal-only"];
const ENDED_WITHOUT_WORK: ReadonlySet<Task["stage"]> = new Set(["rejected", "not-needed"]);
const MODE_LABELS: Record<ModeChoice, string> = { auto: "Auto (by risk)", workflow: "Pick a workflow", "goal-only": "Goal only" };

function canRunBefore(task: Task): boolean {
  if (ENDED_WITHOUT_WORK.has(task.stage) || task.archivedAt !== null || task.fixesPullRequest || task.parentId) return false;
  return !isDoneForDependents(task);
}

export function NewTaskForm({ projects, tasks, preferredProjectId, onCreateTask, onError }: NewTaskFormProps) {
  const [mode, setMode] = useState<ModeChoice>("auto");
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [chosenWorkflowId, setChosenWorkflowId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [goal, setGoal] = useState("");
  const [rounds, setRounds] = useState(DEFAULT_GOAL_ROUNDS);
  const [priority, setPriority] = useState<TaskPriority>("P2");
  const [risk, setRisk] = useState<TaskRisk | null>(null);
  const [isReviewed, setIsReviewed] = useState(false);
  const [isHeld, setIsHeld] = useState(false);
  const [chosenEarlierIds, setChosenEarlierIds] = useState<readonly string[]>([]);
  const [isWaitingForMerge, setIsWaitingForMerge] = useState(false);
  const [targetBranch, setTargetBranch] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || preferredProjectId || projects[0]?.id || "";
  const workflowId = chosenWorkflowId || workflows[0]?.id || "";
  const workflow = workflows.find((candidate) => candidate.id === workflowId);
  const earlierTasks = tasks.filter(canRunBefore).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const dependsOn = chosenEarlierIds.filter((taskId) => earlierTasks.some((task) => task.id === taskId));
  const canSubmit = Boolean(title.trim()) && (mode !== "goal-only" || Boolean(goal.trim())) && (mode !== "workflow" || Boolean(workflowId));

  useEffect(() => {
    callDaemon("listWorkflows", {}).then(setWorkflows).catch(onError);
  }, [onError]);

  const toggleEarlierTask = (taskId: string, isChosen: boolean) => setChosenEarlierIds(isChosen ? [...dependsOn, taskId] : dependsOn.filter((chosenId) => chosenId !== taskId));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    const isCreated = await onCreateTask({
      homeProjectId: projectId,
      title,
      description,
      goal: goal.trim() ? { condition: goal.trim(), rounds } : null,
      mode: mode === "workflow" ? { kind: "workflow", workflowId } : mode === "goal-only" ? { kind: "goal-only", review: isReviewed } : { kind: "auto" },
      priority,
      risk,
      dependsOn,
      waitForMerge: dependsOn.length > 0 && isWaitingForMerge,
      targetBranch: targetBranch.trim() || null,
      parentId: null,
      integrationBranch: null,
      hold: isHeld,
    });
    setIsSubmitting(false);
    if (!isCreated) return;
    setTitle("");
    setDescription("");
    setGoal("");
    setChosenEarlierIds([]);
    setIsWaitingForMerge(false);
  };

  if (projects.length === 0) return <p className="muted">Add a repository first.</p>;

  return (
    <form className="new-run" onSubmit={submit}>
      <p className="muted">The task goes to the backlog. The supervisor checks it is ready, picks the workflow from its risk, and starts it when a slot is free.</p>
      <div className="tabs mode-switch" role="tablist">
        {MODE_CHOICES.map((choice) => (
          <button key={choice} type="button" role="tab" aria-selected={mode === choice} className={mode === choice ? "on" : undefined} data-testid={`task-mode-${choice}`} onClick={() => setMode(choice)}>
            {MODE_LABELS[choice]}
          </button>
        ))}
      </div>
      <label htmlFor="task-project">Main repository</label>
      <select id="task-project" data-testid="task-project-select" value={projectId} onChange={(event) => setChosenProjectId(event.target.value)}>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      {mode === "workflow" && (
        <>
          <label htmlFor="task-workflow">Workflow</label>
          <select id="task-workflow" data-testid="task-workflow-select" value={workflowId} onChange={(event) => setChosenWorkflowId(event.target.value)}>
            {workflows.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
          {workflow && <p className="muted">{workflow.steps.map((step) => `${ROLE_LABELS[step.role]}${step.waitForApproval ? " (waits for you)" : ""}`).join(" → ")} → Gather</p>}
        </>
      )}
      <div className="field-row">
        <label className="inline">
          Priority
          <select data-testid="task-priority-select" value={priority} onChange={(event) => setPriority(PRIORITIES.find((candidate) => candidate === event.target.value) ?? priority)}>
            {PRIORITIES.map((candidate) => (
              <option key={candidate} value={candidate}>
                {candidate}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          Risk
          <select data-testid="task-risk-select" value={risk ?? ""} onChange={(event) => setRisk(RISKS.find((candidate) => candidate === event.target.value) ?? null)}>
            <option value="">Let the supervisor judge</option>
            {RISKS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {candidate}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          Target branch
          <input data-testid="task-target-branch" className="branch-input" placeholder="repo default" value={targetBranch} onChange={(event) => setTargetBranch(event.target.value)} />
        </label>
      </div>
      <label htmlFor="task-title">Title</label>
      <input id="task-title" data-testid="task-title-input" autoFocus placeholder="e.g. Add saved-search alerts" value={title} onChange={(event) => setTitle(event.target.value)} />
      <label htmlFor="task-description">What should be done</label>
      <textarea
        id="task-description"
        data-testid="task-description-input"
        rows={4}
        placeholder="End state, constraints, and a 'Done when' list."
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <label htmlFor="task-goal">
        Goal {mode === "goal-only" ? "" : <span className="muted">(optional; otherwise the developer loops on the plan's acceptance criteria)</span>}
      </label>
      <textarea
        id="task-goal"
        data-testid="task-goal-input"
        rows={2}
        placeholder="Checkable evidence, e.g. `pnpm nx test go-find-api` passes and `pnpm lint` reports no errors"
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
      {mode === "goal-only" && (
        <label className="inline">
          <input type="checkbox" data-testid="task-goal-review" checked={isReviewed} onChange={(event) => setIsReviewed(event.target.checked)} />
          Review before gathering
        </label>
      )}
      {earlierTasks.length > 0 && (
        <fieldset className="earlier-tasks">
          <legend>Run after</legend>
          <div className="earlier-task-list" data-testid="task-earlier-list">
            {earlierTasks.map((task) => (
              <label key={task.id} className="inline">
                <input type="checkbox" data-testid={`task-earlier-${task.id}`} checked={dependsOn.includes(task.id)} onChange={(event) => toggleEarlierTask(task.id, event.target.checked)} />
                <span>
                  {task.title} <span className="muted">· {projects.find((project) => project.id === task.homeProjectId)?.name ?? "unknown"}</span>
                </span>
              </label>
            ))}
          </div>
          <label className="inline">
            <input type="checkbox" data-testid="task-wait-for-merge" disabled={dependsOn.length === 0} checked={dependsOn.length > 0 && isWaitingForMerge} onChange={(event) => setIsWaitingForMerge(event.target.checked)} />
            Wait until they are merged
          </label>
          <p className="muted">Without it, this task starts as soon as they are finished, on top of their open pull request.</p>
        </fieldset>
      )}
      <label className="inline">
        <input type="checkbox" data-testid="task-hold" checked={isHeld} onChange={(event) => setIsHeld(event.target.checked)} />
        Not yet: keep it On hold (it is checked when you drag it to Queued)
      </label>
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="create-task-button" disabled={isSubmitting || !canSubmit}>
          {isHeld ? "Add on hold" : "Add and check"}
        </button>
      </div>
    </form>
  );
}
