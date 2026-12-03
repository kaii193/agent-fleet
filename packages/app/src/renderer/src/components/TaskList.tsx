import { useState, type CSSProperties, type MouseEvent } from "react";
import type { Project, Task } from "@agent-fleet/shared";
import type { ActiveAgent } from "../active-agents";
import { featureHue, featureIdOf } from "../feature-tasks";
import { AgentChip } from "./ActiveAgents";
import { LANES, TaskStageBadge, type LaneKey } from "./TasksView";
import { splitArchived } from "../task-archive";

function FeatureCell({ task, tasks }: { task: Task; tasks: readonly Task[] }) {
  const featureId = featureIdOf(task);
  if (!featureId) return <span className="muted">Standalone</span>;
  const feature = tasks.find((candidate) => candidate.id === featureId);
  const style = { "--feature-hue": featureHue(featureId) } as CSSProperties;
  return (
    <span className={task.integrationBranch ? "chip feature" : "chip feature-tag"} style={style} title={feature?.integrationBranch ?? undefined}>
      {task.integrationBranch ? "Feature" : (feature?.title ?? "Feature")}
    </span>
  );
}

interface TaskListProps {
  tasks: readonly Task[];
  projects: readonly Project[];
  activeAgentsByTask: ReadonlyMap<string, ActiveAgent[]>;
  onSelectTask: (taskId: string) => void;
  onDeleteTasks: (taskIds: readonly string[]) => Promise<void>;
  onTaskContextMenu: (task: Task, event: MouseEvent) => void;
  now: Date;
}

const ARCHIVED = "archived";
const DELETABLE_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "needs-input", "done", "failed", "rejected"]);
const ALL = "all";

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function TaskList({ tasks, projects, activeAgentsByTask, onSelectTask, onDeleteTasks, onTaskContextMenu, now }: TaskListProps) {
  const [query, setQuery] = useState("");
  const [lane, setLane] = useState<LaneKey | typeof ALL | typeof ARCHIVED>(ALL);
  const archivedIds = new Set(splitArchived(tasks, tasks, now).archived.map((task) => task.id));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [isDeleting, setIsDeleting] = useState(false);

  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  const laneStages = lane === ALL || lane === ARCHIVED ? null : (LANES.find((candidate) => candidate.key === lane)?.stages ?? []);
  const needle = query.trim().toLowerCase();
  const visible = [...tasks]
    .filter((task) => (lane === ARCHIVED ? archivedIds.has(task.id) : !laneStages || laneStages.includes(task.stage)))
    .filter((task) => !needle || task.title.toLowerCase().includes(needle) || projectName(task.homeProjectId).toLowerCase().includes(needle))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const selectable = visible.filter((task) => DELETABLE_STAGES.has(task.stage));
  const selectedVisible = selectable.filter((task) => selected.has(task.id));
  const isAllSelected = selectable.length > 0 && selectedVisible.length === selectable.length;

  const toggle = (taskId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  const toggleAll = () => setSelected(isAllSelected ? new Set() : new Set(selectable.map((task) => task.id)));

  const deleteSelected = async () => {
    setIsDeleting(true);
    try {
      await onDeleteTasks(selectedVisible.map((task) => task.id));
      setSelected(new Set());
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <section className="task-list" data-testid="task-list">
      <div className="task-list-toolbar">
        <input data-testid="task-list-search" placeholder="Search title or repository" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select data-testid="task-list-lane" value={lane} onChange={(event) => setLane(event.target.value as LaneKey | typeof ALL | typeof ARCHIVED)}>
          <option value={ALL}>All stages ({tasks.length})</option>
          {LANES.map((candidate) => (
            <option key={candidate.key} value={candidate.key}>
              {candidate.title} ({tasks.filter((task) => candidate.stages.includes(task.stage)).length})
            </option>
          ))}
          <option value={ARCHIVED}>Archived ({archivedIds.size})</option>
        </select>
        <span className="muted">{visible.length} shown</span>
        <button type="button" className="danger" data-testid="task-list-delete" disabled={selectedVisible.length === 0 || isDeleting} onClick={deleteSelected}>
          {isDeleting ? "Deleting…" : `Delete selected (${selectedVisible.length})`}
        </button>
      </div>
      <div className="task-list-scroll">
        <table>
          <thead>
            <tr>
              <th className="check">
                <input type="checkbox" aria-label="Select every deletable task shown" data-testid="task-list-select-all" checked={isAllSelected} disabled={selectable.length === 0} onChange={toggleAll} />
              </th>
              <th>Task</th>
              <th>Feature</th>
              <th>Stage</th>
              <th>Repository</th>
              <th>Agents</th>
              <th>Pull request</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((task) => {
              const isDeletable = DELETABLE_STAGES.has(task.stage);
              const pullRequest = task.landings.find((landing) => landing.prUrl);
              return (
                <tr key={task.id} data-testid="task-list-row" data-task-id={task.id} className={selected.has(task.id) ? "selected" : undefined} onContextMenu={(event) => onTaskContextMenu(task, event)}>
                  <td className="check">
                    <input
                      type="checkbox"
                      aria-label={`Select ${task.title}`}
                      data-testid="task-list-select"
                      checked={selected.has(task.id)}
                      disabled={!isDeletable}
                      title={isDeletable ? undefined : "Running tasks cannot be deleted"}
                      onChange={() => toggle(task.id)}
                    />
                  </td>
                  <td className="title">
                    <button type="button" className="link-button" onClick={() => onSelectTask(task.id)}>
                      {task.title}
                    </button>
                    <span className="task-card-chips">
                      <span className={`chip priority-${task.priority}`}>{task.priority}</span>
                      {task.risk && <span className={`chip risk-${task.risk}`}>{task.risk}</span>}
                    </span>
                  </td>
                  <td>
                    <FeatureCell task={task} tasks={tasks} />
                  </td>
                  <td>
                    <TaskStageBadge stage={task.stage} />
                    {archivedIds.has(task.id) && <span className="chip">Archived</span>}
                  </td>
                  <td className="mono">{projectName(task.homeProjectId)}</td>
                  <td>
                    {(activeAgentsByTask.get(task.id) ?? []).map((agent) => (
                      <AgentChip key={agent.runId} agent={agent} />
                    ))}
                  </td>
                  <td>
                    {pullRequest?.prUrl ? (
                      <a href={pullRequest.prUrl} target="_blank" rel="noreferrer">
                        {pullRequest.prUrl.replace(/^.*\/pull\//, "#")} · {pullRequest.state}
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="muted">{formatWhen(task.updatedAt)}</td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr>
                <td colSpan={7} className="muted empty-row">
                  No task matches.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
