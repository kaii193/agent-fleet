import { useEffect, useState } from "react";
import type { Project, Run, Task, TaskClosure, TaskDocuments } from "@agent-fleet/shared";
import { acceptanceProofOf, canMarkDoneElsewhere, criteriaOf, describeClosure, userTestOf } from "@agent-fleet/shared";
import { featureProgress, parentOf, subTasksOf } from "../feature-tasks";
import { FAILURE_KIND_LABELS, maxRetriesOf } from "../failure-text";
import { formatClock } from "../format";
import { canReopen, DONE_ELSEWHERE_LABEL } from "../task-menu";
import { unfinishedDependenciesOf } from "../task-status-line";
import { Markdown } from "./Markdown";
import { TaskDocumentTabs } from "./TaskDocumentTabs";
import { StatusBadge } from "./StatusBadge";
import { TaskStageBadge } from "./TasksView";
import { ROLE_LABELS } from "./TeamView";

interface TaskDetailProps {
  task: Task;
  tasks: readonly Task[];
  projects: readonly Project[];
  runs: readonly Run[];
  onSelectTask: (taskId: string) => void;
  onLoadDocuments: (taskId: string) => Promise<TaskDocuments | null>;
  onApprove: (taskId: string) => Promise<void>;
  onReject: (taskId: string) => Promise<void>;
  onResubmit: (taskId: string) => Promise<void>;
  onStart: (taskId: string) => Promise<void>;
  onPass: (taskId: string) => Promise<void>;
  onMarkDoneElsewhere: (taskId: string) => void;
  onHold: (taskId: string) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
  onRequestChanges: (taskId: string, note: string) => Promise<void>;
  onReopen: (taskId: string, note: string) => Promise<void>;
  onAnswer: (taskId: string, note: string) => Promise<void>;
  onSelectRun: (runId: string) => void;
  onOpenFile: (path: string) => void;
  onArchive: (taskId: string) => Promise<void>;
  onUnarchive: (taskId: string) => Promise<void>;
  onClose: () => void;
}

interface FeatureLinksProps {
  task: Task;
  tasks: readonly Task[];
  onSelectTask: (taskId: string) => void;
}

function FeatureLinks({ task, tasks, onSelectTask }: FeatureLinksProps) {
  const parent = parentOf(task, tasks);
  if (parent) {
    return (
      <p className="feature-link" data-testid="task-parent">
        Part of{" "}
        <button type="button" className="link" onClick={() => onSelectTask(parent.id)}>
          {parent.title}
        </button>{" "}
        · merges into <code>{parent.integrationBranch}</code>, no pull request of its own
      </p>
    );
  }
  if (!task.integrationBranch) return null;
  const children = subTasksOf(task, tasks);
  const { merged, total } = featureProgress(task, tasks);
  return (
    <section className="feature-parts" data-testid="task-subtasks">
      <h3 className="section-title">
        Feature parts · {merged}/{total} merged into <code>{task.integrationBranch}</code>
      </h3>
      <p className="muted">Each part merges into this branch when its review is clear. When all are merged, this task checks and deep-reviews the whole branch, then opens one pull request.</p>
      <ul className="feature-part-list">
        {children.map((child) => (
          <li key={child.id}>
            <button type="button" className="feature-part" onClick={() => onSelectTask(child.id)}>
              <TaskStageBadge stage={child.stage} />
              <span className="clamp-1">{child.title}</span>
              {child.landings[0] && <code className="muted clamp-1">{child.landings[0].branch}</code>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const DELETABLE_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "needs-input", "done", "failed", "rejected", "not-needed"]);

const UNSTARTED_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog"]);

function describeDependencies(task: Task, tasks: readonly Task[]): string | null {
  if (task.dependsOn.length === 0) return null;
  const unfinished = unfinishedDependenciesOf(task, new Map(tasks.map((candidate) => [candidate.id, candidate])));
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

function describeGoal(run: Run): string {
  if (run.goalOutcome === "met") return `goal met · ${run.goalFeedbackCount} retries`;
  if (run.goalOutcome === "not-met") return `goal not met · ${run.goalFeedbackCount} checks`;
  return `goal loop · ${run.goalFeedbackCount} checks so far`;
}

function TaskCriteria({ task, review, images }: { task: Task; review: string | null; images: Readonly<Record<string, string>> }) {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const proof = review ? acceptanceProofOf(review) : null;
  const userTest = review ? userTestOf(review) : null;
  if (criteria.length === 0 && !proof && task.acceptance.length === 0 && !task.verification && task.personTodos.length === 0) return null;
  const checkStatus = task.verification ? (task.verification.passed ? "lần chạy gần nhất: đạt" : `lần chạy gần nhất: lỗi ở ${task.verification.failures.join("; ")}`) : "chưa chạy";
  return (
    <section className="task-decisions task-criteria" data-testid="task-acceptance">
      <strong>Tiêu chí hoàn thành</strong>
      {proof ? (
        <Markdown text={proof.replace(/<\/?sub>/g, "")} testId="task-criteria-proof" images={images} />
      ) : (
        criteria.length > 0 && (
          <ul data-testid="task-criteria-list">
            {criteria.map((criterion) => (
              <li key={criterion}>
                {criterion} <span className="muted">— chưa có bằng chứng</span>
              </li>
            ))}
          </ul>
        )
      )}
      {userTest && (
        <details data-testid="task-user-test">
          <summary>
            <strong>Cách người dùng kiểm thử</strong> <span className="muted">(cho người kiểm trên app sau khi deploy)</span>
          </summary>
          <Markdown text={userTest} />
        </details>
      )}
      {task.personTodos.length > 0 && (
        <div data-testid="task-person-todos">
          <strong>Cần người làm</strong> <span className="muted">(agent không làm được trên máy này; không chặn task, được ghi vào pull request)</span>
          <ul>
            {task.personTodos.map((todo) => (
              <li key={todo}>{todo}</li>
            ))}
          </ul>
        </div>
      )}
      {(task.acceptance.length > 0 || task.verification) && (
        <details>
          <summary className="muted">
            Lệnh Agent Fleet tự chạy để kiểm ({task.acceptance.length}) — {checkStatus}
          </summary>
          <ul>
            {task.acceptance.map((command) => (
              <li key={command} className="mono">
                {command}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function ClosureBlock({ closure }: { closure: TaskClosure }) {
  const { reference } = closure;
  return (
    <section className="task-decisions" data-testid="task-closure">
      <strong>{describeClosure(closure)}</strong>
      <p className="muted">
        {reference.kind === "pull-request" && (
          <>
            <a href={reference.url} target="_blank" rel="noreferrer">
              Open the pull request
            </a>
            {" · "}
          </>
        )}
        {new Date(closure.at).toLocaleString()}
      </p>
    </section>
  );
}

export function TaskDetail(props: TaskDetailProps) {
  const { task, tasks, projects, runs, onSelectTask, onLoadDocuments, onApprove, onReject, onResubmit, onStart, onPass, onMarkDoneElsewhere, onHold, onDelete, onRequestChanges, onReopen, onAnswer, onSelectRun, onOpenFile, onArchive, onUnarchive, onClose } = props;
  const [documents, setDocuments] = useState<TaskDocuments | null>(null);
  const [note, setNote] = useState("");
  const [reopenNote, setReopenNote] = useState("");
  const [answer, setAnswer] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  const waitingStep = task.stage === "awaiting-approval" ? task.steps[task.stepIndex] : undefined;
  const isPlanApproval = waitingStep?.role === "plan";
  const isNotNeeded = task.stage === "not-needed";
  const taskRuns = runs.filter((run) => run.taskId === task.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    let isCurrent = true;
    onLoadDocuments(task.id).then((loaded) => {
      if (isCurrent) setDocuments(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, [task.id, task.stage, task.planPath, task.reviewPath, task.failureReason, onLoadDocuments]);

  const act = async (action: () => Promise<void>) => {
    setIsBusy(true);
    await action();
    setIsBusy(false);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="modal task-modal task-detail" role="dialog" aria-modal="true" aria-label={task.title} data-testid="task-detail" data-task-id={task.id}>
      <header className="task-modal-head">
        <div className="drawer-top">
          <TaskStageBadge stage={task.stage} />
          <button type="button" className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <h3 className="task-title">{task.title}</h3>
      </header>
      <div className="task-modal-body">
      {task.source && (
        <p className="muted">
          From GitHub issue{" "}
          <a href={task.source.url} target="_blank" rel="noreferrer">
            #{task.source.number}
          </a>
        </p>
      )}
      {isNotNeeded && task.closure && <ClosureBlock closure={task.closure} />}
      <FeatureLinks task={task} tasks={tasks} onSelectTask={onSelectTask} />
      {task.description && <Markdown text={task.description} testId="task-description" />}
      {task.needsPerson && (
        <p className="failure-summary-detail" data-testid="needs-person">
          <strong>Needs you:</strong> {task.needsPerson}
        </p>
      )}
      <TaskCriteria task={task} review={documents?.review?.content ?? null} images={documents?.images ?? {}} />
      {task.budget && task.spent.rounds > 0 && (
        <p className="muted" data-testid="task-budget">
          <strong>Rounds:</strong> {task.spent.rounds}/{task.budget.rounds + task.spent.granted} · {task.spent.runs} agent runs · ${task.spent.costUsd.toFixed(2)}
          {task.spent.rounds >= Math.ceil((task.budget.rounds + task.spent.granted) * 0.8) && <span className="failure"> · close to its budget</span>}
        </p>
      )}
      {!isNotNeeded && task.questions.some((question) => question.status === "open") && (
        <div className="task-decisions" data-testid="task-questions">
          <strong>Questions waiting for you:</strong>
          <ul>
            {task.questions
              .filter((question) => question.status === "open")
              .map((question) => (
                <li key={question.id}>
                  {question.question} <span className="muted">(the developer assumed: {question.assumed})</span>
                </li>
              ))}
          </ul>
          <span className="muted">Answer through Claude (answer_task); the task then goes on.</span>
        </div>
      )}
      {task.decisions.length > 0 && (
        <div className="task-decisions" data-testid="task-decisions">
          <strong>Decisions:</strong>
          <ul>
            {task.decisions.map((decision) => (
              <li key={decision.at}>
                {decision.by === "person" ? "You" : decision.by === "evaluator" ? "Reviewer" : decision.by === "planner" ? "Planner" : "Task Rescue Worker"}: {decision.reason ?? decision.note}
                {decision.reason && <span className="muted"> ({decision.note})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!isNotNeeded && task.failureSummary && <p className="failure-summary-detail" data-testid="failure-summary">{task.failureSummary}</p>}
      {!isNotNeeded && task.failureReason &&
        (task.failureSummary ? (
          <details className="failure-details">
            <summary>Technical details</summary>
            <p className="failure">{task.failureReason}</p>
          </details>
        ) : (
          <p className="failure">{task.failureReason}</p>
        ))}
      {task.reviewSummary && (
        <p className="muted" data-testid="review-summary">
          <strong>Review:</strong> {task.reviewSummary}
        </p>
      )}
      {task.passedSteps.length > 0 && (
        <ul className="muted" data-testid="passed-steps">
          {task.passedSteps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="muted" data-testid="task-meta">
        {describeMeta(task, tasks)}
      </p>
      {task.readinessNote && (
        <p className={task.stage === "needs-input" ? "failure" : "muted"} data-testid="task-readiness">
          Supervisor: {task.readinessNote}
        </p>
      )}
      {task.stage === "on-hold" && (
        <div className="approval">
          <p className="muted">On hold: nothing runs until you start it. You can still edit it (for example through Claude: “update_task …”).</p>
          <button type="button" className="primary" data-testid="start-task-button" disabled={isBusy} onClick={() => act(() => onStart(task.id))}>
            Start
          </button>
        </div>
      )}
      {task.stage === "failed" && (
        <div className="approval">
          <p className="muted">
            Stopped. Resume runs the step that stopped again; earlier steps are kept.
            {task.steps.length > 0 && " Pass marks it Done: the remaining steps are skipped and the pull request is opened with the work as it is; the pull request says that you passed it."}
          </p>
          {task.steps.length > 0 && (
            <textarea
              data-testid="task-answer-input"
              rows={3}
              placeholder={task.needsPerson ? "Your answer, e.g. which option to take. It overrides the parts of the task it contradicts." : "Optional: a decision for the agents, e.g. which option to take."}
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
            />
          )}
          <div className="actions">
            <button
              type="button"
              className="primary"
              data-testid="resume-task-button"
              disabled={isBusy}
              onClick={() =>
                act(async () => {
                  if (answer.trim()) await onAnswer(task.id, answer);
                  else await onStart(task.id);
                  setAnswer("");
                })
              }
            >
              {answer.trim() ? "Answer and resume" : "Resume"}
            </button>
            {task.steps.length > 0 && (
              <button type="button" data-testid="pass-task-button" disabled={isBusy} onClick={() => act(() => onPass(task.id))}>
                Pass → Done
              </button>
            )}
          </div>
        </div>
      )}
      {task.stage === "backlog" && (
        <div className="approval">
          <p className="muted">Queued: the supervisor picks it up when a slot is free{task.dependsOn.length > 0 ? " and its dependencies are merged" : ""}.</p>
          <button type="button" data-testid="hold-task-button" disabled={isBusy} onClick={() => act(() => onHold(task.id))}>
            Put on hold
          </button>
        </div>
      )}
      {canReopen(task) && (
        <div className="approval" data-testid="task-reopen">
          <p className="muted">Not really done? Say what is still missing. The developer goes on from the pull request's branch, the work is reviewed again, and the same pull request is updated.</p>
          <textarea data-testid="task-reopen-input" rows={3} placeholder="What is still not done?" value={reopenNote} onChange={(event) => setReopenNote(event.target.value)} />
          <button
            type="button"
            data-testid="reopen-task-button"
            disabled={isBusy || !reopenNote.trim()}
            onClick={() =>
              act(async () => {
                await onReopen(task.id, reopenNote);
                setReopenNote("");
              })
            }
          >
            Reopen
          </button>
        </div>
      )}
      {task.stage === "done" && (
        <p>
          {task.archivedAt ? (
            <button type="button" className="ghost" data-testid="unarchive-task-button" disabled={isBusy} onClick={() => act(() => onUnarchive(task.id))}>
              Unarchive
            </button>
          ) : (
            <button type="button" className="ghost" data-testid="archive-task-button" disabled={isBusy} onClick={() => act(() => onArchive(task.id))} title="Move it to the Archived group now">
              Archive
            </button>
          )}
        </p>
      )}
      {canMarkDoneElsewhere(task.stage) && (
        <p>
          <button type="button" data-testid="done-elsewhere-button" disabled={isBusy} onClick={() => onMarkDoneElsewhere(task.id)} title="Close it and record the commit or the pull request that did the work">
            {DONE_ELSEWHERE_LABEL}
          </button>
        </p>
      )}
      {DELETABLE_STAGES.has(task.stage) && (
        <p>
          <button type="button" className="ghost danger" data-testid="delete-task-button" disabled={isBusy} onClick={() => act(() => onDelete(task.id))}>
            Delete task
          </button>
        </p>
      )}
      {task.stage === "needs-input" && (
        <div className="approval">
          <p className="muted">Fix the task (for example through Claude Code: “update_task …”), then send it back to the backlog.</p>
          <button type="button" className="primary" data-testid="resubmit-task-button" disabled={isBusy} onClick={() => act(() => onResubmit(task.id))}>
            Back to backlog
          </button>
        </div>
      )}
      {task.steps.length > 0 && (
        <p className="muted" data-testid="task-workflow">
          {task.workflowName}:{" "}
          {task.steps.map((step, index) => (
            <span key={step.role} className={index === task.stepIndex && task.stage !== "done" && !isNotNeeded ? "step-now" : undefined}>
              {index > 0 ? " → " : ""}
              {ROLE_LABELS[step.role]}
            </span>
          ))}
          {" → Gather"}
        </p>
      )}
      {task.goal && (
        <p className="goal-line" data-testid="task-goal">
          🎯 {task.goal.condition} <span className="muted">(gives up after {task.goal.rounds} failed checks)</span>
        </p>
      )}
      {task.reviewVerdict && <p className={`verdict verdict-${task.reviewVerdict}`}>Review verdict: {task.reviewVerdict}</p>}

      {task.repoOrder.length > 0 && (
        <>
          <h3 className="section-title">Order of work</h3>
          <ol className="repo-order">
            {task.repoOrder.map((step, index) => (
              <li key={index} className={task.stage === "developing" && index === task.devStepIndex ? "current" : undefined}>
                {step.map(projectName).join(" + ")}
              </li>
            ))}
          </ol>
        </>
      )}

      {task.stage === "awaiting-approval" && (
        <div className="approval" data-testid="task-approval">
          <p className="muted">
            {isPlanApproval
              ? "The plan is ready. Approve it to start development."
              : "The review is done. Approve to gather the work into a branch, or reject to stop here (the worktrees are kept)."}
          </p>
          <div className="actions">
            <button type="button" className="primary" data-testid="approve-task-button" disabled={isBusy} onClick={() => act(() => onApprove(task.id))}>
              {isPlanApproval ? "Approve plan" : "Approve and gather"}
            </button>
            <button type="button" data-testid="reject-task-button" disabled={isBusy} onClick={() => act(() => onReject(task.id))}>
              Reject
            </button>
          </div>
          {isPlanApproval && (
            <>
              <textarea data-testid="task-changes-input" rows={3} placeholder="What should change in the plan?" value={note} onChange={(event) => setNote(event.target.value)} />
              <button
                type="button"
                data-testid="request-changes-button"
                disabled={isBusy || !note.trim()}
                onClick={() =>
                  act(async () => {
                    await onRequestChanges(task.id, note);
                    setNote("");
                  })
                }
              >
                Request changes
              </button>
            </>
          )}
        </div>
      )}

      {taskRuns.length > 0 && (
        <>
          <h3 className="section-title">Agents on this task</h3>
          <ul className="task-runs">
            {taskRuns.map((run) => (
              <li key={run.id}>
                <button type="button" className="task-run" onClick={() => onSelectRun(run.id)}>
                  <span className="role-tag">{run.role}</span>
                  <span>{projectName(run.projectId)}</span>
                  <StatusBadge status={run.status} />
                  {run.goalRounds !== null && <span className={`chip goal-${run.goalOutcome ?? "running"}`}>{describeGoal(run)}</span>}
                  <span className="muted clamp-2">{run.mergeNote ?? run.lastActivity ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {task.landings.length > 0 && (
        <>
          <h3 className="section-title">Landing</h3>
          <ul className="task-runs" data-testid="task-landings">
            {task.landings.map((landing) => (
              <li key={landing.projectId}>
                {projectName(landing.projectId)} · <code>{landing.branch}</code> · {landing.state}
                {landing.autoMerge && " · auto-merge on"}
                {landing.prUrl && (
                  <>
                    {" · "}
                    <a href={landing.prUrl} target="_blank" rel="noreferrer">
                      PR
                    </a>
                  </>
                )}
                {landing.note && <span className="muted"> · {landing.note}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {documents && <TaskDocumentTabs key={task.id} task={task} documents={documents} onOpenFile={onOpenFile} />}
      </div>
    </div>
    </div>
  );
}
