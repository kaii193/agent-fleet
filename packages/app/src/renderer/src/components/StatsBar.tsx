import type { Run, RunStatus } from "@agent-fleet/shared";
import { countRunsByStatus } from "../console-model";

interface StatsBarProps {
  runs: readonly Run[];
  stoppedTasks: number;
  runningEverywhere: number;
  maxConcurrentRuns: number | null;
}

const COUNTED_STATUSES: ReadonlyArray<[RunStatus, string]> = [
  ["running", "running"],
  ["queued", "queued"],
];

export function StatsBar({ runs, stoppedTasks, runningEverywhere, maxConcurrentRuns }: StatsBarProps) {
  const counts = countRunsByStatus(runs);
  const slotShare = maxConcurrentRuns ? Math.min(1, runningEverywhere / maxConcurrentRuns) : 0;

  return (
    <div className="stats" data-testid="stats-bar">
      {COUNTED_STATUSES.map(([status, label]) => (
        <div className="stat" key={status} data-testid={`stat-${status}`}>
          <i className={`swatch swatch-${status}`} aria-hidden="true" />
          <b>{counts[status]}</b>
          <span>{label}</span>
        </div>
      ))}
      <div className="stat" data-testid="stat-stopped" title="Tasks in the Stopped column">
        <i className="swatch swatch-failed" aria-hidden="true" />
        <b>{stoppedTasks}</b>
        <span>stopped</span>
      </div>
      <div className="stat" data-testid="stat-slots">
        <b>
          {runningEverywhere}/{maxConcurrentRuns ?? "?"}
        </b>
        <span>slots in use</span>
        <div className="slots" aria-hidden="true">
          <i style={{ width: `${slotShare * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
