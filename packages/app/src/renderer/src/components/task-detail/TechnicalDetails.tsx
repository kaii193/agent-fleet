import type { Task } from "@agent-fleet/shared";
import { deadDependenciesOf } from "../../blocked-dependency";
import { FAILURE_KIND_LABELS, maxRetriesOf } from "../../failure-text";
import { formatClock } from "../../format";
import { dependencyWaitTextOf, unfinishedDependenciesOf } from "../../task-status-line";
import { DetailSection } from "./DetailSection";

const UNSTARTED_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog"]);
const CLOSE_TO_BUDGET_SHARE = 0.8;

interface TechnicalDetailsProps {
  task: Task;
  tasks: readonly Task[];
  projectName: (projectId: string) => string;
}

function describeDependencies(task: Task, tasks: readonly Task[]): string | null {
  if (task.dependsOn.length === 0) return null;
  const tasksById = new Map(tasks.map((candidate) => [candidate.id, candidate]));
  const dead = deadDependenciesOf(task, tasksById);
  if (dead.length > 0) return `waits for ${dead.map((dependency) => dependency.title).join(", ")}, which will never finish`;
  const waitText = dependencyWaitTextOf(task, tasksById, (title) => title);
  if (waitText) return `runs ${waitText.charAt(0).toLowerCase()}${waitText.slice(1)}${task.dependencyWait?.reason ? ` (${task.dependencyWait.reason})` : ""}`;
  if (task.stack && task.stage !== "backlog") return `built on ${task.stack.prUrl}, which merges first`;
  const unfinished = unfinishedDependenciesOf(task, tasksById);
  if (unfinished.length === 0) return "the tasks it depends on are done";
  return `waits for ${unfinished.map((dependency) => dependency.title).join(", ")}`;
}

function describeRetry(task: Task): string | null {
  if (task.stage !== "failed" || !task.isRetryable) return null;
  const attempt = `retry ${task.retryCount + 1} of ${maxRetriesOf(task)}`;
  return task.nextAttemptAt ? `${attempt} at ${formatClock(task.nextAttemptAt)}` : `${attempt} soon`;
}

function describeMeta(task: Task, tasks: readonly Task[]): string {
  const readiness = task.isChecked ? "checked" : "not checked yet";
  const mode = task.mode.kind === "auto" ? "workflow chosen by risk" : task.mode.kind === "goal-only" ? "goal only" : "fixed workflow";
  const parts = [
    task.priority,
    task.risk ? `${task.risk} risk` : "risk judged by the supervisor",
    mode,
    UNSTARTED_STAGES.has(task.stage) ? readiness : null,
    describeDependencies(task, tasks),
    task.stage === "failed" && task.failureKind ? `failure: ${FAILURE_KIND_LABELS[task.failureKind]}` : null,
    describeRetry(task),
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

function BudgetLine({ task }: { task: Task }) {
  if (!task.budget || task.spent.rounds === 0) return null;
  const allowedRounds = task.budget.rounds + task.spent.granted;
  const isCloseToBudget = task.spent.rounds >= Math.ceil(allowedRounds * CLOSE_TO_BUDGET_SHARE);
  return (
    <p className="muted" data-testid="task-budget">
      <strong>Rounds:</strong> {task.spent.rounds}/{allowedRounds} · {task.spent.runs} agent runs · ${task.spent.costUsd.toFixed(2)}
      {isCloseToBudget && <span className="failure"> · close to its budget</span>}
    </p>
  );
}

function FailureText({ task }: { task: Task }) {
  if (task.stage === "not-needed") return null;
  return (
    <>
      {task.failureSummary && <p data-testid="failure-summary">{task.failureSummary}</p>}
      {task.failureReason && <p className="failure failure-raw">{task.failureReason}</p>}
    </>
  );
}

function OrderOfWork({ task, projectName }: Omit<TechnicalDetailsProps, "tasks">) {
  if (task.repoOrder.length === 0) return null;
  return (
    <>
      <strong>Order of work</strong>
      <ol className="repo-order">
        {task.repoOrder.map((step, index) => (
          <li key={step.join()} className={task.stage === "developing" && index === task.devStepIndex ? "current" : undefined}>
            {step.map(projectName).join(" + ")}
          </li>
        ))}
      </ol>
    </>
  );
}

export function TechnicalDetails({ task, tasks, projectName }: TechnicalDetailsProps) {
  return (
    <DetailSection title="Technical details" testId="task-technical">
      <p className="muted" data-testid="task-meta">
        {describeMeta(task, tasks)}
      </p>
      {task.workflowName && <p className="muted">Workflow: {task.workflowName}</p>}
      <BudgetLine task={task} />
      <FailureText task={task} />
      {task.reviewSummary && (
        <p data-testid="review-summary">
          <strong>Review:</strong> {task.reviewSummary}
        </p>
      )}
      {task.reviewVerdict && <p className={`verdict verdict-${task.reviewVerdict}`}>Review verdict: {task.reviewVerdict}</p>}
      {task.passedSteps.length > 0 && (
        <ul data-testid="passed-steps">
          {task.passedSteps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {task.readinessNote && <p data-testid="task-readiness">Supervisor: {task.readinessNote}</p>}
      {task.goal && (
        <p className="goal-line" data-testid="task-goal">
          🎯 {task.goal.condition} <span className="muted">(gives up after {task.goal.rounds} failed checks)</span>
        </p>
      )}
      <OrderOfWork task={task} projectName={projectName} />
    </DetailSection>
  );
}
