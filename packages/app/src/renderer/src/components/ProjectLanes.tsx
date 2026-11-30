import type { Project, Run } from "@agent-fleet/shared";
import { groupRunsByProject } from "../console-model";
import { RunCard } from "./RunCard";

interface ProjectLanesProps {
  projects: readonly Project[];
  runs: readonly Run[];
  selectedRunId: string | null;
  now: Date;
  onSelectRun: (runId: string) => void;
}

export function ProjectLanes({ projects, runs, selectedRunId, now, onSelectRun }: ProjectLanesProps) {
  const { activeLanes, idleProjects } = groupRunsByProject(projects, runs);

  if (projects.length === 0) return <p className="muted empty">Add a git repository on the left to start.</p>;

  return (
    <section className="lanes">
      {activeLanes.map(({ project, runs: laneRuns }) => (
        <div className="lane" key={project.id} data-testid="project-lane">
          <div className="lane-head">
            <strong>{project.name}</strong>
            <span className="muted">
              {laneRuns.length} run{laneRuns.length === 1 ? "" : "s"} · {project.repoPath}
            </span>
          </div>
          <div className="run-cards">
            {laneRuns.map((run) => (
              <RunCard key={run.id} run={run} isSelected={run.id === selectedRunId} now={now} onSelect={onSelectRun} />
            ))}
          </div>
        </div>
      ))}
      {idleProjects.length > 0 && (
        <p className="muted idle" data-testid="idle-projects">
          Idle: {idleProjects.map((project) => project.name).join(", ")}
        </p>
      )}
    </section>
  );
}
