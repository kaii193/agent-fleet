import { useCallback, useEffect, useState } from "react";
import type { UpdateMode, UpdateStatus } from "../../../ipc-contract";
import { callDaemon } from "../daemon-api";
import { describeRestartCost, describeRunningWork, describeWaiting, isWorkRunning, type RunningWork } from "../update-text";
import { Markdown } from "./Markdown";
import { Modal } from "./Modal";

interface UpdateDialogProps {
  status: UpdateStatus;
  latest: NonNullable<UpdateStatus["latest"]>;
  onClose: () => void;
}

const WORK_REFRESH_MS = 3_000;
const NOTHING_RUNNING: RunningWork = { runningTasks: 0, otherRuns: 0 };

async function readRunningWork(): Promise<RunningWork> {
  try {
    return await callDaemon("getUpdateReadiness", {});
  } catch {
    return NOTHING_RUNNING;
  }
}

function useRunningWork(isWatching: boolean): { work: RunningWork; refresh: () => Promise<RunningWork> } {
  const [work, setWork] = useState(NOTHING_RUNNING);
  const refresh = useCallback(async () => {
    const latest = await readRunningWork();
    setWork(latest);
    return latest;
  }, []);
  useEffect(() => {
    if (!isWatching) return;
    void refresh();
    const timer = setInterval(() => void refresh(), WORK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isWatching, refresh]);
  return { work, refresh };
}

export function UpdateDialog({ status, latest, onClose }: UpdateDialogProps) {
  const canStart = status.canInstall && status.phase === "idle";
  const { work, refresh } = useRunningWork(canStart);
  const [refusal, setRefusal] = useState<string | null>(null);
  const failure = refusal ?? status.error;

  const start = async (mode: UpdateMode) => {
    const started = await window.agentFleet.startUpdate(latest.version, mode);
    setRefusal(started.ok ? null : started.error);
  };
  const startWhenNothingRuns = async () => {
    if (!isWorkRunning(await refresh())) await start("when-idle");
  };

  return (
    <Modal title={`Update to ${latest.version}`} onClose={onClose}>
      <div className="update-dialog" data-testid="update-dialog">
        <dl className="update-versions">
          <dt>You have</dt>
          <dd data-testid="update-current-version">{status.currentVersion}</dd>
          <dt>New version</dt>
          <dd data-testid="update-new-version">{latest.version}</dd>
        </dl>
        <h3>What changed</h3>
        <div className="update-notes">
          <Markdown text={latest.notes.trim() || "This version has no notes."} testId="update-notes" />
        </div>
        {failure && status.phase === "idle" && (
          <p className="update-error" role="alert" data-testid="update-error">
            {failure}
          </p>
        )}
        {!status.canInstall && (
          <p data-testid="update-from-source">
            This app runs from source. Run <code>git pull</code>, then start it again.
          </p>
        )}
        {canStart && !isWorkRunning(work) && (
          <div className="update-actions">
            <button type="button" className="primary" data-testid="update-start" onClick={() => void startWhenNothingRuns()}>
              {failure ? "Try again" : "Update"}
            </button>
          </div>
        )}
        {canStart && isWorkRunning(work) && (
          <>
            <p data-testid="update-running-work">
              <strong>{describeRunningWork(work)}</strong> {describeRestartCost(work)}
            </p>
            <div className="update-actions">
              <button type="button" data-testid="update-now" onClick={() => void start("now")}>
                Update now
              </button>
              <button type="button" className="primary" data-testid="update-when-idle" onClick={() => void start("when-idle")}>
                Update when idle (recommended)
              </button>
            </div>
          </>
        )}
        {status.phase !== "idle" && <UpdateProgress status={status} />}
      </div>
    </Modal>
  );
}

function UpdateProgress({ status }: { status: UpdateStatus }) {
  if (status.phase === "installing") {
    return (
      <p role="status" data-testid="update-progress">
        Installing. The app closes, then opens again by itself.
      </p>
    );
  }
  const isWaiting = status.phase === "waiting";
  return (
    <>
      <p role="status" data-testid="update-progress">
        {isWaiting ? `${describeWaiting(status.waitingFor)} to finish the current step. New tasks do not start until the update finishes.` : `Downloading ${status.progressPercent}%`}
      </p>
      {!isWaiting && <progress className="update-bar" aria-label="Download progress" max={100} value={status.progressPercent} />}
      <div className="update-actions">
        <button type="button" data-testid="update-cancel" onClick={() => void window.agentFleet.cancelUpdate()}>
          Cancel update
        </button>
      </div>
    </>
  );
}
