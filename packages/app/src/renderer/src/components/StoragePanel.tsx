import { useCallback, useEffect, useState } from "react";
import type { StorageTarget, StorageUsage } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";

interface StoragePanelProps {
  onError: (error: unknown) => void;
  onCleared: () => void;
}

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * 1024;

function formatBytes(bytes: number): string {
  if (bytes >= BYTES_PER_MB) return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
  return `${Math.ceil(bytes / BYTES_PER_KB)} KB`;
}

const CONFIRMATIONS: Record<StorageTarget, string> = {
  "finished-tasks":
    "Delete every done, failed, rejected and no longer needed task, with their run logs, plans, reviews, proofs and leftover worktrees? Pull requests and issues on GitHub are not touched. Tasks that unfinished tasks depend on are kept.",
  "leftover-worktrees": "Delete the worktrees (and their local branches) left by failed, rejected, no longer needed or retried runs? Uncommitted work in them is lost.",
  "sweep-reports": "Delete all saved sweep reports?",
  "daemon-log": "Empty the daemon log?",
};

export function StoragePanel({ onError, onCleared }: StoragePanelProps) {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const load = useCallback(() => {
    callDaemon("getStorageUsage", {}).then(setUsage, onError);
  }, [onError]);

  useEffect(load, [load]);

  const clear = (target: StorageTarget) => {
    if (!window.confirm(CONFIRMATIONS[target])) return;
    setIsBusy(true);
    callDaemon("clearStorage", { target })
      .then((result) => {
        setLastResult(`Removed ${result.removed}${result.skipped.length > 0 ? ` · kept ${result.skipped.length}: ${result.skipped.join("; ")}` : ""}`);
        onCleared();
        load();
      }, onError)
      .finally(() => setIsBusy(false));
  };

  const rows: ReadonlyArray<{ label: string; detail: string; target: StorageTarget | null; testId: string }> = usage
    ? [
        { label: "Finished tasks", detail: `${usage.finishedTaskCount} tasks · task files ${formatBytes(usage.taskFileBytes)} · run logs ${formatBytes(usage.runLogBytes)}`, target: "finished-tasks", testId: "clear-finished-tasks" },
        { label: "Leftover worktrees", detail: `${usage.leftoverWorktreeCount} in your repositories`, target: "leftover-worktrees", testId: "clear-leftover-worktrees" },
        { label: "Sweep reports", detail: `${usage.sweepReportCount} files · ${formatBytes(usage.sweepReportBytes)}`, target: "sweep-reports", testId: "clear-sweep-reports" },
        { label: "Daemon log", detail: formatBytes(usage.daemonLogBytes), target: "daemon-log", testId: "clear-daemon-log" },
      ]
    : [];

  return (
    <section className="agent-setup" data-testid="storage-panel">
      <h2>Storage</h2>
      <p className="muted">Nothing is deleted automatically. {usage && <>Data folder: <span className="mono">{usage.dataDir}</span></>}</p>
      <dl>
        {rows.map((row) => (
          <div key={row.label} className="storage-row">
            <dt>{row.label}</dt>
            <dd>
              <span data-testid={`${row.testId}-detail`}>{row.detail}</span>{" "}
              {row.target && (
                <button type="button" className="ghost" data-testid={row.testId} disabled={isBusy} onClick={() => row.target && clear(row.target)}>
                  Clear
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {lastResult && (
        <p className="muted" data-testid="storage-result">
          {lastResult}
        </p>
      )}
    </section>
  );
}
