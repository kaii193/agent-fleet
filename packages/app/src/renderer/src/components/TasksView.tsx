import { useState, type DragEvent } from "react";
import type { Project, Task, TaskStage } from "@agent-fleet/shared";

interface TasksViewProps {
  tasks: readonly Task[];
  projects: readonly Project[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onStartTask: (taskId: string) => void;
  onHoldTask: (taskId: string) => void;
}

const DRAG_TYPE = "application/x-agent-fleet-task";
const DROP_TARGETS: Partial<Record<TaskStage, { column: string; move: "start" | "hold" }>> = {
  "on-hold": { column: "Backlog", move: "start" },
  backlog: { column: "On hold", move: "hold" },
};

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  "on-hold": "On hold",
  backlog: "Backlog",
  checking: "Being checked",
  "needs-input": "Needs input",
  planning: "Planning",
  "awaiting-approval": "Needs your approval",
  developing: "Developing",
  reviewing: "Reviewing",
  landing: "Landing",
  done: "Done",
  failed: "Failed",
  rejected: "Rejected",
};

const COLUMNS: ReadonlyArray<[string, readonly TaskStage[]]> = [
  ["On hold", ["on-hold"]],
  ["Backlog", ["backlog", "checking"]],
  ["Needs input", ["needs-input"]],
  ["Planning", ["planning"]],
  ["Needs your approval", ["awaiting-approval"]],
  ["Developing", ["developing"]],
  ["Reviewing", ["reviewing"]],
  ["Landing", ["landing"]],
  ["Done", ["done"]],
  ["Stopped", ["failed", "rejected"]],
];

function describeProgress(task: Task): string {
  if (task.stage === "on-hold") return `${task.priority} · press Start to queue it`;
  if (task.stage === "backlog") return `${task.priority}${task.risk ? ` · ${task.risk} risk` : ""}${task.dependsOn.length > 0 ? ` · waits for ${task.dependsOn.length} task(s)` : ""}`;
  if (task.stage === "needs-input") return task.readinessNote ?? "Needs input";
  if (task.stage === "checking") return "Supervisor is checking it";
  if (task.stage === "developing") return `Step ${Math.min(task.devStepIndex + 1, task.repoOrder.length)} of ${task.repoOrder.length}`;
  if (task.stage === "failed") return task.failureReason ?? "Failed";
  if (task.planRunIds.length > 1 && task.stage === "planning") return `Re-planning (round ${task.planRunIds.length})`;
  return "";
}

export function TaskStageBadge({ stage }: { stage: TaskStage }) {
  return <span className={`badge task-stage-${stage}`}>{TASK_STAGE_LABELS[stage]}</span>;
}

export function TasksView({ tasks, projects, selectedTaskId, onSelectTask, onStartTask, onHoldTask }: TasksViewProps) {
  const [dragged, setDragged] = useState<Task | null>(null);
  const dropTargetFor = (task: Task | null) => (task ? DROP_TARGETS[task.stage] : undefined);
  const acceptsDrop = (column: string) => dropTargetFor(dragged)?.column === column;

  const beginDrag = (event: DragEvent<HTMLButtonElement>, task: Task) => {
    event.dataTransfer.setData(DRAG_TYPE, task.id);
    event.dataTransfer.effectAllowed = "move";
    setDragged(task);
  };

  const dropOn = (event: DragEvent<HTMLElement>, column: string) => {
    event.preventDefault();
    const taskId = event.dataTransfer.getData(DRAG_TYPE);
    const task = tasks.find((candidate) => candidate.id === taskId) ?? null;
    setDragged(null);
    const target = dropTargetFor(task);
    if (!task || target?.column !== column) return;
    if (target.move === "start") onStartTask(task.id);
    else onHoldTask(task.id);
  };

  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  const newestFirst = [...tasks].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  if (tasks.length === 0) {
    return <p className="muted empty">No tasks yet. Use “+ New task” to give the team its first one.</p>;
  }

  return (
    <div className="task-board">
      {COLUMNS.map(([title, stages]) => {
        const columnTasks = newestFirst.filter((task) => stages.includes(task.stage));
        return (
          <section
            className={acceptsDrop(title) ? "task-column drop-target" : "task-column"}
            key={title}
            data-testid={`task-column-${title}`}
            onDragOver={(event) => {
              if (acceptsDrop(title)) event.preventDefault();
            }}
            onDrop={(event) => dropOn(event, title)}
          >
            <h2>
              {title} <span className="muted">{columnTasks.length}</span>
            </h2>
            {columnTasks.map((task) => (
              <button
                type="button"
                key={task.id}
                data-testid="task-item"
                data-stage={task.stage}
                draggable={Boolean(DROP_TARGETS[task.stage])}
                onDragStart={(event) => beginDrag(event, task)}
                onDragEnd={() => setDragged(null)}
                className={task.id === selectedTaskId ? "task-card selected" : "task-card"}
                onClick={() => onSelectTask(task.id)}
              >
                <TaskStageBadge stage={task.stage} />
                <strong className="clamp-2">{task.title}</strong>
                <span className="muted">{projectName(task.homeProjectId)}</span>
                {describeProgress(task) && <span className="muted clamp-2">{describeProgress(task)}</span>}
              </button>
            ))}
            {columnTasks.length === 0 && <p className="muted idle">Nothing here</p>}
          </section>
        );
      })}
    </div>
  );
}
