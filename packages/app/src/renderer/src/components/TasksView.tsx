import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from "react";
import { cardTitleOf, type Project, type Task, type TaskPriority, type TaskStage } from "@agent-fleet/shared";
import type { ActiveAgent } from "../active-agents";
import { BOARD_COLUMNS, groupKeyOf, pullRequestsOf, sortForGroup, type BoardColumn, type BoardContext, type BoardGroup, type ColumnKey, type GroupKey } from "../board-groups";
import { reviewResultOf, setupTargetsOf, type SetupTarget } from "../board-pull-requests";
import { featureHue, featureIdOf } from "../feature-tasks";
import { summarizeFailure } from "../failure-text";
import { needsYouCardOf, type NeedsYouCard } from "../needs-you-card";
import { pullRequestActionOf } from "../task-detail-model";
import { dependencyNamesOf, dependencyWaitTextOf, statusLineOf } from "../task-status-line";
import { useCardSummaries, type SummarizeCard } from "../use-card-summaries";
import { AgentChip } from "./ActiveAgents";
import { ColumnInfo } from "./ColumnInfo";
import { NeedsYouSentences } from "./NeedsYouSentences";

interface TasksViewProps {
  activeAgentsByTask: ReadonlyMap<string, ActiveAgent[]>;
  tasks: readonly Task[];
  board: BoardContext;
  isConnected: boolean;
  projects: readonly Project[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onStartTask: (taskId: string) => void;
  onHoldTask: (taskId: string) => void;
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
  onTaskContextMenu: (task: Task, event: MouseEvent) => void;
  onSummarizeCard: SummarizeCard;
}

interface OpenInfo {
  column: ColumnKey;
  isPinned: boolean;
}

type DropTarget = { move: "start" | "hold"; group: GroupKey } | { move: "confirm-setup"; column: ColumnKey };

const DRAG_TYPE = "application/x-agent-fleet-task";
const DROP_TARGETS: Partial<Record<TaskStage, DropTarget>> = {
  "on-hold": { group: "queued", move: "start" },
  failed: { group: "queued", move: "start" },
  backlog: { group: "on-hold", move: "hold" },
};
const SETUP_DROP_TARGET: DropTarget = { move: "confirm-setup", column: "finished" };
const FEATURE_GROUPS_SHOWN: ReadonlySet<GroupKey> = new Set(["decide", "rescue-gave-up", "setup", "pull-request", "waiting-fix", "waiting-merge"]);
const PULL_REQUEST_GROUPS: ReadonlySet<GroupKey> = new Set(["setup", "pull-request"]);
const PRIORITIES_SHOWN: ReadonlySet<TaskPriority> = new Set(["P0", "P1"]);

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
  "not-needed": "No longer needed",
};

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
  group: GroupKey;
  needsYouCard: NeedsYouCard | null;
  repositoryName: string;
  pullRequestAction: string | null;
  reviewResult: string | null;
  setupTargets: readonly SetupTarget[];
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
  waitsFor: readonly string[];
  waitText: string | null;
  workingAgents: readonly ActiveAgent[];
  isSelected: boolean;
  onSelect: () => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
}

function TaskCard({ task, group, needsYouCard, repositoryName, pullRequestAction, reviewResult, setupTargets, onConfirmSetup, waitsFor, waitText, workingAgents, isSelected, onSelect, onDragStart, onDragEnd, onContextMenu }: TaskCardProps) {
  const statusLine = statusLineOf(task, { group, waitsFor, waitText, pullRequestAction });
  const featureId = featureIdOf(task);
  const featureStyle = featureId ? ({ "--feature-hue": featureHue(featureId) } as CSSProperties) : undefined;
  return (
    <button
      type="button"
      data-testid="task-item"
      data-task-id={task.id}
      data-stage={task.stage}
      draggable={group === "setup" || Boolean(DROP_TARGETS[task.stage])}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onContextMenu={onContextMenu}
      className={["task-card", isSelected ? "selected" : "", featureId ? "in-feature" : ""].filter(Boolean).join(" ")}
      style={featureStyle}
      onClick={onSelect}
    >
      <span className="task-card-title">
        {PRIORITIES_SHOWN.has(task.priority) && (
          <span className={`chip priority-${task.priority}`} data-testid="task-priority">
            {task.priority}
          </span>
        )}
        <strong>{needsYouCard ? cardTitleOf(task.title) : task.title}</strong>
      </span>
      {needsYouCard ? (
        <NeedsYouSentences what={needsYouCard.what} todo={needsYouCard.todo} />
      ) : (
        <span className="task-card-note clamp-2" data-testid="task-status-line" title={statusLine}>
          {statusLine}
        </span>
      )}
      {reviewResult && (
        <span className="task-card-note clamp-1" data-testid="task-review-result" title={reviewResult}>
          {reviewResult}
        </span>
      )}
      {setupTargets.length > 0 && (
        <span
          role="button"
          tabIndex={0}
          className="card-confirm"
          data-testid="card-confirm-setup"
          onClick={(event) => {
            event.stopPropagation();
            onConfirmSetup(setupTargets);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onConfirmSetup(setupTargets);
          }}
        >
          Confirm setup is done
        </span>
      )}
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
      </span>
    </button>
  );
}

function groupTasks(tasks: readonly Task[], board: BoardContext): ReadonlyMap<GroupKey, Task[]> {
  const byGroup = new Map<GroupKey, Task[]>();
  for (const task of tasks) {
    const key = groupKeyOf(task, board);
    if (task.integrationBranch && !FEATURE_GROUPS_SHOWN.has(key)) continue;
    byGroup.set(key, [...(byGroup.get(key) ?? []), task]);
  }
  return byGroup;
}

export function TasksView({ activeAgentsByTask, tasks, board, isConnected, projects, selectedTaskId, onSelectTask, onStartTask, onHoldTask, onConfirmSetup, onTaskContextMenu, onSummarizeCard }: TasksViewProps) {
  useCardSummaries(tasks, board, isConnected, onSummarizeCard);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<GroupKey>>(new Set());
  const [openInfo, setOpenInfo] = useState<OpenInfo | null>(null);
  const closeInfo = useCallback(() => setOpenInfo(null), []);
  const revealTimer = useRef<number | undefined>(undefined);
  const receivingGroup = useRef<HTMLElement | null>(null);
  const dropTargetOf = (taskId: string | null): DropTarget | undefined => {
    const task = taskId ? board.tasksById.get(taskId) : undefined;
    if (!task) return undefined;
    return groupKeyOf(task, board) === "setup" ? SETUP_DROP_TARGET : DROP_TARGETS[task.stage];
  };
  const draggedTarget = dropTargetOf(draggedId);
  const acceptingGroup = draggedTarget && draggedTarget.move !== "confirm-setup" ? draggedTarget.group : null;
  const acceptingColumn = draggedTarget?.move === "confirm-setup" ? draggedTarget.column : null;
  const setupTargetsFor = (task: Task) => (groupKeyOf(task, board) === "setup" ? setupTargetsOf(pullRequestsOf(task, board)) : []);
  const tasksByGroup = groupTasks(tasks, board);

  useEffect(() => {
    if (acceptingGroup) receivingGroup.current?.scrollIntoView({ block: "nearest" });
  }, [acceptingGroup]);

  useEffect(() => () => window.clearTimeout(revealTimer.current), []);

  const beginDrag = (event: DragEvent<HTMLButtonElement>, taskId: string) => {
    event.dataTransfer.setData(DRAG_TYPE, taskId);
    event.dataTransfer.effectAllowed = "move";
    revealTimer.current = window.setTimeout(() => setDraggedId(taskId), 0);
  };

  const endDrag = () => {
    window.clearTimeout(revealTimer.current);
    setDraggedId(null);
  };

  const dropOn = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const taskId = event.dataTransfer.getData(DRAG_TYPE);
    const target = dropTargetOf(taskId);
    endDrag();
    const task = board.tasksById.get(taskId);
    if (!task || !target) return;
    if (target.move === "confirm-setup") onConfirmSetup(setupTargetsFor(task));
    else if (target.move === "start") onStartTask(taskId);
    else onHoldTask(taskId);
  };

  const toggleGroup = (group: GroupKey) =>
    setOpenGroups((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });

  const hoverInfo = (column: ColumnKey, isInside: boolean) =>
    setOpenInfo((current) => {
      if (current?.isPinned) return current;
      if (isInside) return { column, isPinned: false };
      return current?.column === column ? null : current;
    });

  const toggleInfo = (column: ColumnKey) => setOpenInfo((current) => (current?.column === column && current.isPinned ? null : { column, isPinned: true }));

  if (tasks.length === 0) {
    return <p className="muted empty">No tasks yet. Use “+ New task”, or ask Claude to hand work to Agent Fleet.</p>;
  }

  const renderCard = (task: Task, group: GroupKey) => (
    <TaskCard
      key={task.id}
      task={task}
      group={group}
      needsYouCard={needsYouCardOf(task, board)}
      repositoryName={projects.find((project) => project.id === task.homeProjectId)?.name ?? "unknown"}
      pullRequestAction={pullRequestActionOf(task, board)}
      reviewResult={PULL_REQUEST_GROUPS.has(group) ? reviewResultOf(task, pullRequestsOf(task, board)[0]) : null}
      setupTargets={setupTargetsFor(task)}
      onConfirmSetup={onConfirmSetup}
      waitsFor={dependencyNamesOf(task, board.tasksById)}
      waitText={dependencyWaitTextOf(task, board.tasksById)}
      workingAgents={activeAgentsByTask.get(task.id) ?? []}
      isSelected={task.id === selectedTaskId}
      onSelect={() => onSelectTask(task.id)}
      onDragStart={(event) => beginDrag(event, task.id)}
      onDragEnd={endDrag}
      onContextMenu={(event) => onTaskContextMenu(task, event)}
    />
  );

  const renderGroup = (group: BoardGroup) => {
    const groupedTasks = sortForGroup(tasksByGroup.get(group.key) ?? [], group.order);
    const isAccepting = acceptingGroup === group.key;
    if (groupedTasks.length === 0 && !isAccepting) return null;
    const isOpen = !group.startsCollapsed || openGroups.has(group.key);
    const heading = (
      <>
        <h3>{group.title}</h3>
        <span className="count">{groupedTasks.length}</span>
      </>
    );
    return (
      <section
        key={group.key}
        ref={isAccepting ? receivingGroup : undefined}
        className={isAccepting ? "task-group drop-target" : "task-group"}
        data-testid={`task-group-${group.key}`}
        onDragOver={(event) => {
          if (isAccepting) event.preventDefault();
        }}
        onDrop={isAccepting ? dropOn : undefined}
      >
        {group.startsCollapsed ? (
          <button type="button" className="task-group-head" aria-expanded={isOpen} data-testid={`task-group-toggle-${group.key}`} onClick={() => toggleGroup(group.key)}>
            <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
            {heading}
          </button>
        ) : (
          <header className="task-group-head">{heading}</header>
        )}
        {isOpen && group.hint && (
          <p className="task-group-hint" data-testid={`task-group-hint-${group.key}`}>
            {group.hint}
          </p>
        )}
        {isOpen && groupedTasks.map((task) => renderCard(task, group.key))}
        {groupedTasks.length === 0 && <p className="task-column-empty">Drop here</p>}
      </section>
    );
  };

  const renderColumn = (column: BoardColumn) => {
    const count = column.groups.reduce((total, group) => total + (tasksByGroup.get(group.key)?.length ?? 0), 0);
    const isReceiving = column.groups.some((group) => group.key === acceptingGroup);
    const isAcceptingColumn = column.key === acceptingColumn;
    if (column.isHiddenWhenEmpty && count === 0) return null;
    return (
      <section
        className={`task-column column-${column.key}${isAcceptingColumn ? " drop-target" : ""}`}
        key={column.key}
        data-testid={`task-column-${column.key}`}
        onDragOver={(event) => {
          if (isAcceptingColumn) event.preventDefault();
        }}
        onDrop={isAcceptingColumn ? dropOn : undefined}
      >
        <header className="task-column-head">
          <h2>{column.title}</h2>
          <ColumnInfo
            column={column}
            isOpen={openInfo?.column === column.key}
            onHover={(isInside) => hoverInfo(column.key, isInside)}
            onToggle={() => toggleInfo(column.key)}
            onClose={closeInfo}
          />
          <span className="count">{count}</span>
        </header>
        <div className="task-column-body">
          {column.groups.map(renderGroup)}
          {isAcceptingColumn && <p className="task-column-empty">Drop here to confirm its setup is done</p>}
          {count === 0 && !isReceiving && !isAcceptingColumn && <p className="task-column-empty">{column.emptyText}</p>}
        </div>
      </section>
    );
  };

  return <div className="task-board">{BOARD_COLUMNS.map(renderColumn)}</div>;
}
