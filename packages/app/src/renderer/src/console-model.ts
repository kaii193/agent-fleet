import type { Project, Run, RunStatus, Workspace } from "@agent-fleet/shared";
import type { BoardFilter } from "./app-state";

export interface WorkspaceGroup {
  workspace: Workspace | null;
  members: Array<{ project: Project; role: string | null }>;
}

export function groupProjectsByWorkspace(workspaces: readonly Workspace[], projects: readonly Project[]): WorkspaceGroup[] {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const grouped = workspaces.map((workspace) => ({
    workspace,
    members: workspace.repos.flatMap((repo) => {
      const project = projectById.get(repo.projectId);
      return project ? [{ project, role: repo.role }] : [];
    }),
  }));
  const groupedIds = new Set(workspaces.flatMap((workspace) => workspace.repos.map((repo) => repo.projectId)));
  const ungrouped = projects.filter((project) => !groupedIds.has(project.id)).map((project) => ({ project, role: null }));
  return ungrouped.length > 0 ? [...grouped, { workspace: null, members: ungrouped }] : grouped;
}

export function applyBoardFilter(groups: readonly WorkspaceGroup[], filter: BoardFilter): WorkspaceGroup[] {
  if (filter.kind === "all") return [...groups];
  if (filter.kind === "workspace") return groups.filter((group) => group.workspace?.id === filter.id);
  return groups
    .map((group) => ({ ...group, members: group.members.filter((member) => member.project.id === filter.id) }))
    .filter((group) => group.members.length > 0);
}

const ATTENTION_STATUSES: ReadonlySet<RunStatus> = new Set(["failed", "interrupted"]);
const ATTENTION_WINDOW_MS = 24 * 60 * 60 * 1000;
const RECENT_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(["running", "queued"]);
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

export interface ProjectLane {
  project: Project;
  runs: Run[];
}

export interface ProjectLanes {
  activeLanes: ProjectLane[];
  idleProjects: Project[];
}

function newestFirst(left: Run, right: Run): number {
  return right.createdAt.localeCompare(left.createdAt);
}

export function countRunsByStatus(runs: readonly Run[]): Record<RunStatus, number> {
  const counts: Record<RunStatus, number> = { running: 0, queued: 0, failed: 0, interrupted: 0, stopped: 0, succeeded: 0 };
  for (const run of runs) counts[run.status] += 1;
  return counts;
}

export function groupRunsByProject(projects: readonly Project[], runs: readonly Run[]): ProjectLanes {
  const lanes = projects.map((project) => ({
    project,
    runs: runs.filter((run) => run.projectId === project.id).sort(newestFirst),
  }));
  return {
    activeLanes: lanes.filter((lane) => lane.runs.length > 0),
    idleProjects: lanes.filter((lane) => lane.runs.length === 0).map((lane) => lane.project),
  };
}

export interface TaskRunGroup {
  taskId: string | null;
  isWorker: boolean;
  runs: Run[];
  totalCostUsd: number;
}

const WORKER_GROUP_KEY = "worker:pr-review";

export function isRecentRun(run: Run, now: Date): boolean {
  if (ACTIVE_RUN_STATUSES.has(run.status)) return true;
  return new Date(run.finishedAt ?? run.createdAt).getTime() >= now.getTime() - RECENT_RUN_WINDOW_MS;
}

export function groupRunsByTask(runs: readonly Run[]): TaskRunGroup[] {
  const groups = new Map<string, TaskRunGroup>();
  for (const run of [...runs].sort(newestFirst)) {
    const isWorker = run.role === "pr-review";
    const key = isWorker ? WORKER_GROUP_KEY : (run.taskId ?? run.id);
    const group = groups.get(key) ?? { taskId: run.taskId, isWorker, runs: [], totalCostUsd: 0 };
    groups.set(key, { ...group, runs: [...group.runs, run], totalCostUsd: group.totalCostUsd + (run.totalCostUsd ?? 0) });
  }
  return [...groups.values()];
}

export function selectAttentionRuns(runs: readonly Run[], now: Date): Run[] {
  const cutoff = now.getTime() - ATTENTION_WINDOW_MS;
  return runs
    .filter((run) => run.taskId === null && run.role !== "pr-review")
    .filter((run) => ATTENTION_STATUSES.has(run.status) || run.mergeState === "needs-you")
    .filter((run) => new Date(run.finishedAt ?? run.createdAt).getTime() >= cutoff)
    .sort(newestFirst);
}

export function formatElapsed(run: Run, now: Date): string {
  if (!run.startedAt) return "not started";
  const end = run.finishedAt ? new Date(run.finishedAt) : now;
  const totalSeconds = Math.max(0, Math.round((end.getTime() - new Date(run.startedAt).getTime() - (run.sleptMs ?? 0)) / MS_PER_SECOND));
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  if (minutes < 1) return `${totalSeconds}s`;
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
  return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${minutes % MINUTES_PER_HOUR}m`;
}

export function summarizePrompt(prompt: string): string {
  return prompt.split("\n").find((line) => line.trim().length > 0)?.trim() ?? prompt;
}
