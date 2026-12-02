import { useState } from "react";
import type { AgentProfile, Project, Run, Task } from "@agent-fleet/shared";
import { agentNameFor } from "../active-agents";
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

function ProjectLane({ project, runs, tasks, agents, selectedRunId, now, onSelectRun }: LaneProps) {
  const [isShowingOlder, setIsShowingOlder] = useState(false);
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
        const title = group.taskId ? (taskById.get(group.taskId)?.title ?? "Deleted task") : firstRun ? summarizePrompt(firstRun.prompt) : "Quick run";
        return (
          <section className="task-runs" key={group.taskId ?? firstRun?.id}>
            <header className="task-runs-head">
              <strong title={title}>{group.taskId ? title : `Quick run · ${title}`}</strong>
              <span className="muted mono">
                {group.runs.length} run{group.runs.length === 1 ? "" : "s"} · {formatCost(group.totalCostUsd)}
              </span>
            </header>
            <div className="run-cards">
              {group.runs.map((run) => (
                <RunCard key={run.id} run={run} agentName={agentNameFor(run, agentById)} isSelected={run.id === selectedRunId} now={now} onSelect={onSelectRun} />
              ))}
            </div>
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
