import type { Run, RunMergeState } from "@agent-fleet/shared";

const GATHER_LABELS: Record<RunMergeState, string> = {
  waiting: "Waiting to gather",
  resolving: "Resolving conflicts",
  merged: "Gathered",
  "needs-you": "Gather needs you",
};

export function GatherBadge({ run }: { run: Run }) {
  return (
    <>
      {run.resolvesRunId && <span className="badge badge-resolver">Resolver</span>}
      {run.mergeState && <span className={`badge badge-gather-${run.mergeState}`}>{GATHER_LABELS[run.mergeState]}</span>}
    </>
  );
}
