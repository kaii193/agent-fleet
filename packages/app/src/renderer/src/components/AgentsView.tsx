import type { DaemonInfo, Project, Run, Workspace } from "@agent-fleet/shared";
import { formatElapsed, summarizePrompt } from "../console-model";
import { formatCost } from "../format";
import { StatusBadge } from "./StatusBadge";

interface AgentsViewProps {
  runs: readonly Run[];
  projects: readonly Project[];
  workspaces: readonly Workspace[];
  daemonInfo: DaemonInfo | null;
  selectedRunId: string | null;
  now: Date;
  onSelectRun: (runId: string) => void;
  onSetMaxConcurrentRuns: (count: number) => void;
}

const MIN_AGENTS = 1;
const MAX_AGENTS = 16;

const ACTIVE_STATUSES: ReadonlySet<Run["status"]> = new Set(["running", "queued"]);
const RECENT_LIMIT = 12;

function locate(run: Run, projects: readonly Project[], workspaces: readonly Workspace[]) {
  const project = projects.find((candidate) => candidate.id === run.projectId);
  const workspace = workspaces.find((candidate) => candidate.repos.some((repo) => repo.projectId === run.projectId));
  const role = workspace?.repos.find((repo) => repo.projectId === run.projectId)?.role ?? null;
  return { projectName: project?.name ?? "unknown", workspaceName: workspace?.name ?? "—", role };
}

function AgentTable({ title, runs, ...context }: { title: string; runs: readonly Run[] } & Omit<AgentsViewProps, "runs" | "daemonInfo">) {
  return (
    <section className="agent-table">
      <h2>
        {title} <span className="muted">({runs.length})</span>
      </h2>
      {runs.length === 0 ? (
        <p className="muted">None right now.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Workspace</th>
                <th>Repository</th>
                <th>Task</th>
                <th>Last step</th>
                <th>Time</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const where = locate(run, context.projects, context.workspaces);
                return (
                  <tr
                    key={run.id}
                    data-testid="agent-row"
                    className={run.id === context.selectedRunId ? "selected" : undefined}
                    onClick={() => context.onSelectRun(run.id)}
                  >
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td>{where.workspaceName}</td>
                    <td>
                      {where.projectName}
                      {where.role && <em className="role-tag">{where.role}</em>}
                    </td>
                    <td className="task-cell"><span className="clamp-2">{summarizePrompt(run.prompt)}</span></td>
                    <td className="now-cell">{run.lastActivity ?? (run.status === "queued" ? "Waiting for a free slot" : "—")}</td>
                    <td className="mono">{formatElapsed(run, context.now)}</td>
                    <td className="mono">{formatCost(run.totalCostUsd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AgentsView(props: AgentsViewProps) {
  const { runs, daemonInfo } = props;
  const newestFirst = [...runs].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const active = newestFirst.filter((run) => ACTIVE_STATUSES.has(run.status));
  const recent = newestFirst.filter((run) => !ACTIVE_STATUSES.has(run.status)).slice(0, RECENT_LIMIT);
  const agent = daemonInfo?.agent;

  return (
    <div className="agents-view">
      <section className="agent-setup" data-testid="agent-setup">
        <h2>Agent setup</h2>
        <dl>
          <dt>Model</dt>
          <dd className="mono">{agent?.model ?? "your Claude Code default"}</dd>
          <dt>Tools</dt>
          <dd>{agent?.allowedTools.join(", ") ?? "—"}</dd>
          <dt>Limits</dt>
          <dd>{agent ? `${agent.maxTurns === null ? "no turn limit" : `${agent.maxTurns} turns`}, ${agent.maxBudgetUsd === null ? "no cost limit" : `$${agent.maxBudgetUsd}`} per run` : "—"}</dd>
          <dt>Parallel</dt>
          <dd className="slot-control">
            {daemonInfo ? (
              <>
                <button type="button" className="ghost" data-testid="slots-down" disabled={daemonInfo.maxConcurrentRuns <= MIN_AGENTS} onClick={() => props.onSetMaxConcurrentRuns(daemonInfo.maxConcurrentRuns - 1)}>
                  −
                </button>
                <strong data-testid="slots-value">{daemonInfo.maxConcurrentRuns}</strong>
                <button type="button" className="ghost" data-testid="slots-up" disabled={daemonInfo.maxConcurrentRuns >= MAX_AGENTS} onClick={() => props.onSetMaxConcurrentRuns(daemonInfo.maxConcurrentRuns + 1)}>
                  +
                </button>
                <span className="muted">agents at once · applies now; each agent needs about 0.3–2 GB of RAM</span>
              </>
            ) : (
              "—"
            )}
          </dd>
          <dt>Conflicts</dt>
          <dd>An agent resolves them; its note says what it kept</dd>
          <dt>GitHub issues</dt>
          <dd>{daemonInfo ? (daemonInfo.issuePollMinutes > 0 ? `Checked every ${daemonInfo.issuePollMinutes} min` : "Not checked automatically") : "—"}</dd>
          <dt>Sweep</dt>
          <dd>{daemonInfo ? (daemonInfo.sweepMinutes > 0 ? `Every ${daemonInfo.sweepMinutes} min; stops runs idle for ${daemonInfo.stuckMinutes} min` : "Off") : "—"}</dd>
          <dt>Context</dt>
          <dd>Workspace AGENTS.md + the repository's CLAUDE.md, added to every run</dd>
        </dl>
      </section>
      <AgentTable title="Working now" {...props} runs={active} />
      <AgentTable title="Recently finished" {...props} runs={recent} />
    </div>
  );
}
