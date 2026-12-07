import { useState, type CSSProperties, type DragEvent, type MouseEvent } from "react";
import type { Project, Task, TaskPriority, TaskStage } from "@agent-fleet/shared";
import type { ActiveAgent } from "../active-agents";
import { featureHue, featureIdOf } from "../feature-tasks";
import { summarizeFailure } from "../failure-text";
import { AgentChip } from "./ActiveAgents";
import { splitArchived } from "../task-archive";

interface TasksViewProps {
  activeAgentsByTask: ReadonlyMap<string, ActiveAgent[]>;
  tasks: readonly Task[];
  projects: readonly Project[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onStartTask: (taskId: string) => void;
  onHoldTask: (taskId: string) => void;
  onTaskContextMenu: (task: Task, event: MouseEvent) => void;
  now: Date;
}

export type LaneKey = "on-hold" | "queued" | "in-progress" | "dev-done" | "reviewing" | "needs-human" | "done" | "stopped";

export interface Lane {
  key: LaneKey;
  title: string;
  stages: readonly TaskStage[];
  matches?: (task: Task) => boolean;
  hint: string | null;
  order: "priority" | "recent";
}

// Agents decide and finish on their own; only tasks left from before that, or a workflow step a
// person configured to approve, still wait here.
export function needsHuman(task: Task): boolean {
  if (task.stage === "needs-input" || task.stage === "awaiting-approval") return true;
  return task.stage === "failed" && task.needsPerson !== null;
}

export const LANES: readonly Lane[] = [
  { key: "on-hold", title: "On hold", stages: ["on-hold"], hint: "Not started yet. Drag to Queued to check and run", order: "priority" },
  { key: "queued", title: "Queued", stages: ["backlog", "checking"], hint: "Checked tasks run by priority when a slot is free", order: "priority" },
  { key: "in-progress", title: "In progress", stages: ["planning", "developing"], hint: "Planning, developing, or fixing what QC found", order: "recent" },
  { key: "dev-done", title: "Dev done", stages: ["reviewing"], matches: (task) => task.isChecking === true, hint: "The developer finished; Agent Fleet runs the gates and acceptance commands itself", order: "recent" },
  { key: "reviewing", title: "Reviewing", stages: ["reviewing", "landing"], matches: (task) => task.isChecking !== true, hint: "QC tests every criterion; a clear review opens the pull request", order: "recent" },
  { key: "needs-human", title: "Needs human", stages: ["needs-input", "awaiting-approval", "failed"], matches: needsHuman, hint: "Only a person can move these on: each says what to do", order: "recent" },
  { key: "done", title: "Done", stages: ["done"], hint: null, order: "recent" },
  { key: "stopped", title: "Stopped", stages: ["failed", "rejected"], matches: (task) => !needsHuman(task), hint: "Stopped on its own: it retries, then the Task Rescue Worker decides, and at worst opens the work done as a pull request. Stopped by you stays here.", order: "recent" },
];

export function isInLane(lane: Lane, task: Task): boolean {
  return lane.stages.includes(task.stage) && (lane.matches?.(task) ?? true);
}

const FAILURE_KIND_LABELS: Record<NonNullable<Task["failureKind"]>, string> = {
  code: "code still failing",
  conflict: "merge conflict",
  environment: "environment",
  permission: "needs a permission",
  spec: "task needs a decision",
};

const DRAG_TYPE = "application/x-agent-fleet-task";
const DROP_TARGETS: Partial<Record<TaskStage, { lane: LaneKey; move: "start" | "hold" }>> = {
  "on-hold": { lane: "queued", move: "start" },
  failed: { lane: "queued", move: "start" },
  backlog: { lane: "on-hold", move: "hold" },
};
const PRIORITY_RANK: Record<TaskPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
const TRAILING_REFERENCE_PATTERN = /\s*\(([^()]*#\d+)\)\s*$/;
const SHORT_TITLE_LENGTH = 28;

function splitTitle(title: string): { text: string; reference: string | null } {
  const match = TRAILING_REFERENCE_PATTERN.exec(title);
  if (!match?.[1]) return { text: title, reference: null };
  return { text: title.slice(0, match.index), reference: match[1] };
}

function shortName(title: string): string {
  const { text, reference } = splitTitle(title);
  if (reference) return reference.slice(reference.indexOf("#"));
  return text.length <= SHORT_TITLE_LENGTH ? text : `${text.slice(0, SHORT_TITLE_LENGTH)}…`;
}

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  "on-hold": "On hold",
  backlog: "Queued",
  checking: "Being checked",
  "needs-input": "Needs input",
  planning: "Planning",
  "awaiting-approval": "Approve plan",
  developing: "Developing",
  reviewing: "Reviewing",
  landing: "Landing",
  done: "Done",
  failed: "Failed",
  rejected: "Rejected",
};

function isParked(task: Task): boolean {
  return task.stage === "on-hold" && task.readinessNote !== null && !task.isChecked;
}

function describeProgress(task: Task): string | null {
  if (isParked(task)) return task.readinessNote;
  if (task.stage === "needs-input") return task.readinessNote ?? "Needs input";
  if (task.stage === "checking") return "Supervisor is checking it";
  if (task.stage === "reviewing" && task.isChecking) return "Agent Fleet is running the gates and acceptance commands";
  if (task.stage === "developing" && task.fixRunIds.length > 0 && task.reviewSummary) return `Review asked for fixes: ${task.reviewSummary}`;
  if (task.stage === "developing" && task.repoOrder.length > 1) return `Step ${Math.min(task.devStepIndex + 1, task.repoOrder.length)} of ${task.repoOrder.length}`;
  if (task.stage === "failed") return task.failureReason ?? "Failed";
  if (task.stage === "planning" && task.planRunIds.length > 1) return `Re-planning (round ${task.planRunIds.length})`;
  if (task.stage === "done" && task.parentId) return "Merged into the feature branch";
  const openPullRequest = task.landings.find((landing) => landing.state === "open");
  if (task.stage === "done" && openPullRequest) return "PR open, waiting for a merge";
  return null;
}

function sortForLane(tasks: readonly Task[], order: Lane["order"]): Task[] {
  if (order === "recent") return [...tasks].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return [...tasks].sort((left, right) => PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] || left.createdAt.localeCompare(right.createdAt));
}

export function TaskStageBadge({ stage }: { stage: TaskStage }) {
  return <span className={`badge task-stage-${stage}`}>{TASK_STAGE_LABELS[stage]}</span>;
}

export function FailureBox({ task }: { task: Task }) {
  const failure = summarizeFailure(task);
  if (!failure) return null;
  return (
    <span className="failure-box" data-testid="failure-box" title={task.failureReason ?? undefined}>
      {failure.kind && <span className={`failure-kind kind-${failure.kind}`}>{failure.kind}</span>}
      {task.failureSummary && <span className="failure-summary clamp-4">{task.failureSummary}</span>}
      {!task.failureSummary && failure.needed && (
        <span className="failure-needed clamp-3">
          <strong>Needed:</strong> {failure.needed}
        </span>
      )}
      {!task.failureSummary && <span className="failure-cause clamp-2">{failure.cause}</span>}
    </span>
  );
}

interface TaskCardProps {
  task: Task;
  repositoryName: string;
  partOf: string | null;
  waitsFor: readonly string[];
  workingAgents: readonly ActiveAgent[];
  showsStage: boolean;
  isSelected: boolean;
  isDraggable: boolean;
  onSelect: () => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
}

function TaskCard({ task, repositoryName, partOf, waitsFor, workingAgents, showsStage, isSelected, isDraggable, onSelect, onDragStart, onDragEnd, onContextMenu }: TaskCardProps) {
  const progress = describeProgress(task);
  const { text, reference } = splitTitle(task.title);
  const featureId = featureIdOf(task);
  const featureStyle = featureId ? ({ "--feature-hue": featureHue(featureId) } as CSSProperties) : undefined;
  return (
    <button
      type="button"
      data-testid="task-item"
      data-stage={task.stage}
      draggable={isDraggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onContextMenu={onContextMenu}
      className={["task-card", isSelected ? "selected" : "", featureId ? "in-feature" : ""].filter(Boolean).join(" ")}
      style={featureStyle}
      onClick={onSelect}
    >
      <span className="task-card-chips">
        <span className={`chip priority-${task.priority}`}>{task.priority}</span>
        {task.risk && <span className={`chip risk-${task.risk}`}>{task.risk} risk</span>}
        {showsStage && task.stage !== "backlog" && <TaskStageBadge stage={task.stage} />}
        {task.stage === "backlog" && !task.isChecked && <span className="chip">Not checked</span>}
        {task.stage === "on-hold" && task.isChecked && <span className="chip ready">Ready</span>}
        {isParked(task) && <span className="chip blocked">Blocked</span>}
        {task.stage === "failed" && task.isRetryable && (
          <span className="chip" data-testid="auto-retry" title="Agent Fleet starts it again by itself, about 15 minutes after it stopped">
            Fixes itself · retry {task.retryCount + 1}/{task.failureKind === "permission" || task.failureKind === "spec" ? 1 : 3}
          </span>
        )}
        {task.stage === "failed" && !task.isRetryable && <span className="chip blocked">Needs you{task.failureKind ? ` · ${FAILURE_KIND_LABELS[task.failureKind]}` : ""}</span>}
        {reference && <span className="chip reference">{reference}</span>}
      </span>
      <strong className="task-card-title" title={task.title}>
        {text}
      </strong>
      {task.stage === "failed" ? (
        <FailureBox task={task} />
      ) : (
        progress && <span className={task.stage === "needs-input" || isParked(task) ? "task-card-note attention clamp-3" : "task-card-note clamp-2"}>{progress}</span>
      )}
      {waitsFor.length > 0 && <span className="task-card-note">After {waitsFor.join(", ")}</span>}
      {workingAgents.length > 0 && (
        <span className="task-card-agents">
          {workingAgents.map((agent) => (
            <AgentChip key={agent.runId} agent={agent} />
          ))}
        </span>
      )}
      <span className="task-card-footer">
        <span className="task-card-repo">{repositoryName}</span>
        {task.landings
          .filter((landing) => landing.prUrl)
          .map((landing) => (
            <span
              key={landing.prUrl}
              role="link"
              tabIndex={0}
              className={`pr-chip pr-${landing.state}`}
              data-testid="pr-chip"
              title={`Open ${landing.prUrl} in your browser`}
              onClick={(event) => {
                event.stopPropagation();
                window.open(landing.prUrl ?? "", "_blank");
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.stopPropagation();
                window.open(landing.prUrl ?? "", "_blank");
              }}
            >
              PR #{landing.prUrl?.split("/").pop()} ↗
            </span>
          ))}
        {partOf && (
          <span className="feature-name" data-testid="feature-tag" title={`Part of ${partOf}`}>
            {partOf}
          </span>
        )}
      </span>
    </button>
  );
}

export function TasksView({ activeAgentsByTask, tasks, projects, selectedTaskId, onSelectTask, onStartTask, onHoldTask, onTaskContextMenu, now }: TasksViewProps) {
  const [dragged, setDragged] = useState<Task | null>(null);
  const [isShowingArchived, setIsShowingArchived] = useState(false);
  const dropTargetFor = (task: Task | null) => (task ? DROP_TARGETS[task.stage] : undefined);
  const acceptsDrop = (lane: LaneKey) => dropTargetFor(dragged)?.lane === lane;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  const unfinishedDependencies = (task: Task) =>
    task.dependsOn
      .map((dependencyId) => byId.get(dependencyId))
      .filter((dependency): dependency is Task => dependency !== undefined && dependency.stage !== "done")
      .map((dependency) => shortName(dependency.title));

  const beginDrag = (event: DragEvent<HTMLButtonElement>, task: Task) => {
    event.dataTransfer.setData(DRAG_TYPE, task.id);
    event.dataTransfer.effectAllowed = "move";
    setDragged(task);
  };

  const dropOn = (event: DragEvent<HTMLElement>, lane: LaneKey) => {
    event.preventDefault();
    const task = byId.get(event.dataTransfer.getData(DRAG_TYPE)) ?? null;
    setDragged(null);
    const target = dropTargetFor(task);
    if (!task || target?.lane !== lane) return;
    if (target.move === "start") onStartTask(task.id);
    else onHoldTask(task.id);
  };

  if (tasks.length === 0) {
    return <p className="muted empty">No tasks yet. Use “+ New task”, or ask Claude to hand work to Agent Fleet.</p>;
  }

  return (
    <div className="task-board">
      {LANES.map((lane) => {
        const { active: laneTasks, archived } = splitArchived(
          sortForLane(
            tasks.filter((task) => !task.integrationBranch && isInLane(lane, task)),
            lane.order,
          ),
          tasks,
          now,
        );
        const renderCard = (task: Task) => (
          <TaskCard
            key={task.id}
            task={task}
            repositoryName={projectName(task.homeProjectId)}
            partOf={task.parentId ? shortName(byId.get(task.parentId)?.title ?? "a feature") : null}
            waitsFor={task.stage === "on-hold" || task.stage === "backlog" ? unfinishedDependencies(task) : []}
            workingAgents={activeAgentsByTask.get(task.id) ?? []}
            showsStage={lane.stages.length > 1}
            isSelected={task.id === selectedTaskId}
            isDraggable={Boolean(DROP_TARGETS[task.stage])}
            onSelect={() => onSelectTask(task.id)}
            onDragStart={(event) => beginDrag(event, task)}
            onDragEnd={() => setDragged(null)}
            onContextMenu={(event) => onTaskContextMenu(task, event)}
          />
        );
        const classes = ["task-column", `lane-${lane.key}`, acceptsDrop(lane.key) ? "drop-target" : "", laneTasks.length === 0 ? "is-empty" : ""].filter(Boolean).join(" ");
        return (
          <section
            className={classes}
            key={lane.key}
            data-testid={`task-column-${lane.key}`}
            onDragOver={(event) => {
              if (acceptsDrop(lane.key)) event.preventDefault();
            }}
            onDrop={(event) => dropOn(event, lane.key)}
          >
            <header className="task-column-head">
              <h2>{lane.title}</h2>
              <span className="count">{laneTasks.length}</span>
            </header>
            {lane.hint && laneTasks.length > 0 && <p className="task-column-hint">{lane.hint}</p>}
            <div className="task-column-body">
              {laneTasks.map(renderCard)}
              {laneTasks.length === 0 && archived.length === 0 && <p className="task-column-empty">{acceptsDrop(lane.key) ? "Drop here" : "Empty"}</p>}
              {archived.length > 0 && (
                <button type="button" className="ghost archived-toggle" data-testid="archived-toggle" onClick={() => setIsShowingArchived((isShowing) => !isShowing)} title="Done tasks whose pull request was merged or closed more than 7 days ago, parts of finished features, and tasks you archived">
                  {isShowingArchived ? "Hide archived" : `Archived (${archived.length})`}
                </button>
              )}
              {isShowingArchived && <div className="archived-cards">{archived.map(renderCard)}</div>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
