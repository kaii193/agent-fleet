import type { Run } from "@agent-fleet/shared";
import { formatElapsed, summarizePrompt } from "../console-model";
import { formatCost } from "../format";
import { StatusBadge } from "./StatusBadge";

interface RunCardProps {
  run: Run;
  isSelected: boolean;
  now: Date;
  onSelect: (runId: string) => void;
}

export function RunCard({ run, isSelected, now, onSelect }: RunCardProps) {
  return (
    <button
      type="button"
      data-testid="run-item"
      data-run-id={run.id}
      data-status={run.status}
      className={isSelected ? "run-card selected" : "run-card"}
      onClick={() => onSelect(run.id)}
    >
      <span className="run-card-row">
        <span className="badges">
          <StatusBadge status={run.status} />
          {run.mergedInto && <span className="badge badge-merged">Merged</span>}
        </span>
        <span className="mono muted">{run.id.slice(0, 8)}</span>
      </span>
      <span className="run-card-title">{summarizePrompt(run.prompt)}</span>
      {run.failureReason && <span className="run-card-reason">{run.failureReason}</span>}
      <span className="run-card-row mono muted">
        <span>{formatElapsed(run, now)}</span>
        <span>{formatCost(run.totalCostUsd)}</span>
      </span>
    </button>
  );
}
