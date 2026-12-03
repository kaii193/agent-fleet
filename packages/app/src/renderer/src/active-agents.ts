import type { AgentProfile, DaemonInfo, Project, Run, RunRole, Task } from "@agent-fleet/shared";

export interface ActiveAgent {
  runId: string;
  projectId: string;
  taskId: string | null;
  agentName: string;
  role: RunRole;
  model: string;
  repositoryName: string;
  taskTitle: string | null;
  status: Run["status"];
  startedAt: string | null;
  lastActivity: string | null;
}

export const RUN_ROLE_LABELS: Record<RunRole, string> = {
  adhoc: "Quick run",
  supervise: "Check",
  plan: "Plan",
  dev: "Develop",
  review: "Review",
  resolve: "Resolve conflict",
  diagnose: "Diagnose",
  "pr-review": "PR Reviewer Worker",
};

export function agentNameFor(run: Run, agentById: ReadonlyMap<string, AgentProfile>): string {
  const agent = run.agentId ? agentById.get(run.agentId) : undefined;
  return agent?.name ?? RUN_ROLE_LABELS[run.role];
}

const ACTIVE_STATUSES: ReadonlySet<Run["status"]> = new Set(["queued", "running"]);

export function listActiveAgents(runs: readonly Run[], agents: readonly AgentProfile[], projects: readonly Project[], tasks: readonly Task[], daemonInfo: DaemonInfo | null): ActiveAgent[] {
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  return runs
    .filter((run) => ACTIVE_STATUSES.has(run.status))
    .sort((left, right) => (left.startedAt ?? left.createdAt).localeCompare(right.startedAt ?? right.createdAt))
    .map((run) => {
      const agent = run.agentId ? agentById.get(run.agentId) : undefined;
      return {
        runId: run.id,
        projectId: run.projectId,
        taskId: run.taskId,
        agentName: agentNameFor(run, agentById),
        role: run.role,
        model: agent?.model ?? daemonInfo?.agent.model ?? "default model",
        repositoryName: projectById.get(run.projectId)?.name ?? "unknown",
        taskTitle: run.taskId ? (taskById.get(run.taskId)?.title ?? null) : null,
        status: run.status,
        startedAt: run.startedAt,
        lastActivity: run.lastActivity,
      };
    });
}

export function groupByTask(active: readonly ActiveAgent[]): ReadonlyMap<string, ActiveAgent[]> {
  const byTask = new Map<string, ActiveAgent[]>();
  for (const agent of active) {
    if (!agent.taskId) continue;
    byTask.set(agent.taskId, [...(byTask.get(agent.taskId) ?? []), agent]);
  }
  return byTask;
}
