import { RUN_ROLE_LABELS, type ActiveAgent } from "../active-agents";

const MS_PER_MINUTE = 60_000;

export function ClaudeMark({ size = 16 }: { size?: number }) {
  const rays = [0, 45, 90, 135, 180, 225, 270, 315];
  return (
    <svg className="claude-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {rays.map((angle) => (
        <line key={angle} x1="12" y1="12" x2="12" y2="2.5" strokeWidth="3" strokeLinecap="round" transform={`rotate(${angle} 12 12)`} />
      ))}
    </svg>
  );
}

export function AgentChip({ agent }: { agent: ActiveAgent }) {
  return (
    <span className={`agent-chip role-${agent.role}`} title={`${agent.agentName} · ${RUN_ROLE_LABELS[agent.role]} · ${agent.model} · ${agent.repositoryName}`}>
      <ClaudeMark size={12} />
      {agent.agentName}
      {agent.status === "queued" && <span className="muted"> (waiting)</span>}
    </span>
  );
}

function elapsed(startedAt: string | null, now: Date): string {
  if (!startedAt) return "waiting for a slot";
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / MS_PER_MINUTE));
  return minutes < 1 ? "just started" : `${minutes} min`;
}

interface ActiveAgentsProps {
  agents: readonly ActiveAgent[];
  pausedUntil: string | null;
  onResumeNow: () => void;
  maxConcurrentRuns: number | null;
  now: Date;
  onSelectRun: (runId: string) => void;
}

export function ActiveAgents({ agents, pausedUntil, maxConcurrentRuns, now, onSelectRun, onResumeNow }: ActiveAgentsProps) {
  return (
    <section className="active-agents" data-testid="active-agents">
      {pausedUntil && (
        <p className="paused-banner" data-testid="paused-banner">
          Paused: the Claude usage limit was reached. Agents start again at {new Date(pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}; queued and interrupted work resumes from where it stopped.{" "}
          <button type="button" className="ghost" data-testid="resume-now" title="Đã nạp thêm credit? Chạy lại ngay; nếu vẫn hết hạn mức, Agent Fleet tự tạm dừng lại" onClick={onResumeNow}>
            Chạy lại ngay
          </button>
        </p>
      )}
      <header className="active-agents-head">
        <strong>Running now</strong>
        <span className="muted">
          {agents.filter((agent) => agent.status === "running" && agent.role !== "pr-review").length} of {maxConcurrentRuns ?? "?"} task slots
        </span>
      </header>
      {agents.length === 0 && <p className="muted active-agents-empty">No agent is working right now.</p>}
      {agents.map((agent) => (
        <button type="button" key={agent.runId} className={`active-agent role-${agent.role}`} data-testid="active-agent" onClick={() => onSelectRun(agent.runId)}>
          <span className="active-agent-avatar">
            <ClaudeMark size={18} />
          </span>
          <span className="active-agent-who">
            <strong>{agent.agentName}</strong>
            <span className="muted">
              {RUN_ROLE_LABELS[agent.role]} · {agent.model}
            </span>
          </span>
          <span className="active-agent-what">
            <span className="clamp-1">{agent.taskTitle ?? "Quick run"}</span>
            <span className="muted clamp-1">
              {agent.repositoryName} · {elapsed(agent.startedAt, now)}
              {agent.lastActivity ? ` · ${agent.lastActivity}` : ""}
            </span>
          </span>
        </button>
      ))}
    </section>
  );
}
