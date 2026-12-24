import type { Task } from "@agent-fleet/shared";
import { progressStepsOf, type ProgressStep, type StepState } from "../../task-detail-model";
import { ROLE_LABELS } from "../TeamView";
import { PlainText } from "./PlainText";

const STEP_ICONS: Record<StepState, string> = { done: "✓", current: "●", stopped: "✕", next: "○" };
const STEP_WORDS: Record<StepState, string> = { done: "Done", current: "Now", stopped: "Stopped", next: "Next" };

interface TaskProgressProps {
  task: Task;
  activity: string | null;
  projectName: (projectId: string) => string;
}

function stepLabelOf({ name }: ProgressStep, task: Task): string {
  if (name !== "gather") return ROLE_LABELS[name];
  return task.parentId ? "Merge into the feature" : "Pull request";
}

function PullRequestLinks({ task, projectName }: Omit<TaskProgressProps, "activity">) {
  const landings = task.landings.filter((landing) => landing.prUrl);
  if (landings.length === 0) return null;
  return (
    <ul className="progress-links" data-testid="task-pull-requests">
      {landings.map((landing) => (
        <li key={landing.projectId}>
          <a href={landing.prUrl ?? ""} target="_blank" rel="noreferrer">
            Pull request in {projectName(landing.projectId)}
          </a>{" "}
          · {landing.state}
        </li>
      ))}
    </ul>
  );
}

export function TaskProgress({ task, activity, projectName }: TaskProgressProps) {
  const steps = progressStepsOf(task);
  return (
    <section className="detail-block" data-testid="task-progress">
      <h3>Progress</h3>
      {steps.length === 0 && <p>{task.stage === "done" ? "Finished" : "Not started yet"}</p>}
      {steps.length > 0 && (
        <ol className="progress-steps" data-testid="task-workflow">
          {steps.map((step) => (
            <li key={step.name} className={`progress-step progress-${step.state}`} data-state={step.state}>
              <span className="progress-icon" aria-hidden="true">
                {STEP_ICONS[step.state]}
              </span>
              <span>{stepLabelOf(step, task)}</span>
              <span className="progress-word">{STEP_WORDS[step.state]}</span>
            </li>
          ))}
        </ol>
      )}
      {activity && (
        <p className="muted" data-testid="task-activity">
          <PlainText text={activity} />
        </p>
      )}
      <PullRequestLinks task={task} projectName={projectName} />
    </section>
  );
}
