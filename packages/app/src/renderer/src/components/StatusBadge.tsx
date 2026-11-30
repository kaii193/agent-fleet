import type { RunStatus } from "@agent-fleet/shared";

export const STATUS_LABELS: Record<RunStatus, string> = {
  running: "Running",
  queued: "Queued",
  failed: "Failed",
  interrupted: "Interrupted",
  stopped: "Stopped",
  succeeded: "Done",
};

export function StatusBadge({ status }: { status: RunStatus }) {
  return (
    <span className={`badge badge-${status}`}>
      {status === "running" && <span className="live" aria-hidden="true" />}
      {STATUS_LABELS[status]}
    </span>
  );
}
