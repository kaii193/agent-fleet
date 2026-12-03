import { useState } from "react";
import type { AgentProfile, Project, Run, Task } from "@agent-fleet/shared";
import { agentNameFor, RUN_ROLE_LABELS } from "../active-agents";
import { groupRunsByProject, groupRunsByTask, isRecentRun, summarizePrompt } from "../console-model";
import { formatCost } from "../format";
import { RunCard } from "./RunCard";

interface ProjectLanesProps {
  projects: readonly Project[];
  runs: readonly Run[];
  tasks: readonly Task[];
  agents: readonly AgentProfile[];
  selectedRunId: string | null;
  now: Date;
  onSelectRun: (runId: string) => void;
}

interface LaneProps extends Omit<ProjectLanesProps, "projects" | "runs"> {
  project: Project;
  runs: readonly Run[];
}

const ACTIVE_STATUSES = new Set<Run["status"]>(["running", "queued"]);
const STATUS_MARKS: Record<Run["status"], string> = { queued: "…", running: "●", succeeded: "✓", failed: "✗", stopped: "■", interrupted: "↻" };

function formatDuration(run: Run, now: Date): string {
  if (!run.startedAt) return "queued";
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now.getTime();
  const seconds = Math.max(0, Math.round((end - Date.parse(run.startedAt)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;
}

const PULL_REQUEST_NUMBER_PATTERN = /pull request #(\d+)/;

function stepLabel(run: Run): string {
  if (run.role !== "pr-review") return RUN_ROLE_LABELS[run.role];
  const pullRequest = PULL_REQUEST_NUMBER_PATTERN.exec(run.prompt)?.[1];
  return pullRequest ? `PR #${pullRequest}` : "PR review";
}

const MAX_TIMELINE_STEPS = 8;

function countByStep(runs: readonly Run[]): string {
  const counts = new Map<string, number>();
  for (const run of runs) {
    const label = run.role === "pr-review" ? "PR review" : RUN_ROLE_LABELS[run.role];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => `${count} ${label}`).join(" · ");
}

function RunTimeline({ runs, now }: { runs: readonly Run[]; now: Date }) {
  const oldestFirst = [...runs].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const hidden = Math.max(0, oldestFirst.length - MAX_TIMELINE_STEPS);
  return (
    <span className="run-timeline" data-testid="run-timeline">
      {hidden > 0 && (
        <span className="run-step run-step-more" title={countByStep(oldestFirst.slice(0, hidden))}>
          +{hidden} earlier
        </span>
      )}
      {oldestFirst.slice(hidden).map((run) => (
        <span key={run.id} className={`run-step status-${run.status}`} title={`${RUN_ROLE_LABELS[run.role]} · ${run.status}${run.failureReason ? ` · ${run.failureReason}` : ""}`}>
          {stepLabel(run)} {formatDuration(run, now)} {STATUS_MARKS[run.status]}
        </span>
      ))}
    </span>
  );
}

function ProjectLane({ project, runs, tasks, agents, selectedRunId, now, onSelectRun }: LaneProps) {
  const [isShowingOlder, setIsShowingOlder] = useState(false);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const recentRuns = runs.filter((run) => isRecentRun(run, now));
  const olderCount = runs.length - recentRuns.length;
  const shownRuns = isShowingOlder ? runs : recentRuns;

  return (
    <div className="lane" data-testid="project-lane">
      <div className="lane-head">
        <strong>{project.name}</strong>
        <span className="muted">{project.repoPath}</span>
      </div>
      {shownRuns.length === 0 && <p className="muted">No runs in the last 24 hours.</p>}
      {groupRunsByTask(shownRuns).map((group) => {
        const firstRun = group.runs[0];
        const title = group.isWorker ? "Workers › PR Reviewer Worker" : group.taskId ? (taskById.get(group.taskId)?.title ?? "Deleted task") : firstRun ? summarizePrompt(firstRun.prompt) : "Quick run";
        const key = group.isWorker ? "worker:pr-review" : (group.taskId ?? firstRun?.id ?? title);
        const isActive = group.runs.some((run) => ACTIVE_STATUSES.has(run.status));
        const isExpanded = isActive !== toggled.has(key);
        const toggle = () =>
          setToggled((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        return (
          <section className={`task-runs${isActive ? " is-active" : ""}`} key={key}>
            <button type="button" className="task-runs-head" aria-expanded={isExpanded} onClick={toggle}>
              <span className="task-runs-caret" aria-hidden="true">
                {isExpanded ? "▾" : "▸"}
              </span>
              <strong className="task-runs-title" title={title}>{group.taskId || group.isWorker ? title : `Quick run · ${title}`}</strong>
              <span className="muted mono">
                {group.runs.length} run{group.runs.length === 1 ? "" : "s"} · {formatCost(group.totalCostUsd)}
              </span>
              {group.runs.length > MAX_TIMELINE_STEPS && <span className="run-counts muted">{countByStep(group.runs)}</span>}
              <RunTimeline runs={group.runs} now={now} />
            </button>
            {isExpanded && (
              <div className="run-cards">
                {group.runs.map((run) => (
                  <RunCard key={run.id} run={run} agentName={agentNameFor(run, agentById)} isSelected={run.id === selectedRunId} now={now} onSelect={onSelectRun} />
                ))}
              </div>
            )}
          </section>
        );
      })}
      {olderCount > 0 && (
        <button type="button" className="ghost show-older" data-testid="show-older-runs" onClick={() => setIsShowingOlder(!isShowingOlder)}>
          {isShowingOlder ? "Hide older runs" : `Show older runs (${olderCount})`}
        </button>
      )}
    </div>
  );
}

export function ProjectLanes({ projects, runs, ...laneProps }: ProjectLanesProps) {
  const { activeLanes, idleProjects } = groupRunsByProject(projects, runs);

  if (projects.length === 0) return <p className="muted idle">No repositories here yet.</p>;

  return (
    <section className="lanes">
      {activeLanes.map(({ project, runs: laneRuns }) => (
        <ProjectLane key={project.id} project={project} runs={laneRuns} {...laneProps} />
      ))}
      {idleProjects.length > 0 && (
        <p className="muted idle" data-testid="idle-projects">
          Idle: {idleProjects.map((project) => project.name).join(", ")}
        </p>
      )}
    </section>
  );
}
