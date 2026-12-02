import type { Run } from "@agent-fleet/shared";
import { RUN_ROLE_LABELS } from "../active-agents";
import { formatElapsed, summarizePrompt } from "../console-model";
import { formatCost } from "../format";
import { ClaudeMark } from "./ActiveAgents";
import { GatherBadge } from "./GatherBadge";
import { StatusBadge } from "./StatusBadge";

interface RunCardProps {
  run: Run;
  agentName: string;
  isSelected: boolean;
  now: Date;
  onSelect: (runId: string) => void;
}

function describeRunNow(run: Run): string {
  if (run.failureReason) return run.failureReason;
  if (run.lastActivity) return run.lastActivity;
  return run.taskId ? "" : summarizePrompt(run.prompt);
}

export function RunCard({ run, agentName, isSelected, now, onSelect }: RunCardProps) {
  const note = describeRunNow(run);
  return (
    <button
      type="button"
      data-testid="run-item"
      data-run-id={run.id}
      data-status={run.status}
      className={`run-card role-${run.role}${isSelected ? " selected" : ""}`}
      onClick={() => onSelect(run.id)}
    >
      <span className="run-card-row">
        <span className="run-card-agent">
          <ClaudeMark size={14} />
          <strong className="clamp-1">{agentName}</strong>
          <span className="muted">{RUN_ROLE_LABELS[run.role]}</span>
        </span>
        <span className="badges">
          <StatusBadge status={run.status} />
          <GatherBadge run={run} />
        </span>
      </span>
      {note && <span className={run.failureReason ? "run-card-reason" : "run-card-note"}>{note}</span>}
      <span className="run-card-row mono muted">
        <span>{formatElapsed(run, now)}</span>
        <span>{formatCost(run.totalCostUsd)}</span>
        <span>{run.id.slice(0, 8)}</span>
      </span>
    </button>
  );
}
