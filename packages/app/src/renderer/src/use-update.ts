import { useCallback, useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "../../ipc-contract";
import { LiveUpdates } from "./live-updates";

export interface UpdateState {
  status: UpdateStatus | null;
  isDialogOpen: boolean;
  isChecking: boolean;
  openDialog: () => void;
  closeDialog: () => void;
  checkNow: () => void;
}

function describeCheck({ currentVersion, latest }: UpdateStatus): string {
  if (!latest) return `You have the latest version (${currentVersion}).`;
  return `Version ${latest.version} is available. Open it with the update button at the top.`;
}

export function useUpdate(showNotice: (message: string) => void, reportError: (error: unknown) => void): UpdateState {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const isDialogOpenNow = useRef(isDialogOpen);
  isDialogOpenNow.current = isDialogOpen;
  const openDialog = useCallback(() => setIsDialogOpen(true), []);
  const closeDialog = useCallback(() => setIsDialogOpen(false), []);

  useEffect(() => {
    const liveUpdates = new LiveUpdates<UpdateStatus>();
    const unsubscribe = window.agentFleet.onUpdateStatus((newer) => {
      liveUpdates.record(newer);
      setStatus(newer);
    });
    liveUpdates
      .waitFor(() => window.agentFleet.getUpdateStatus())
      .then(({ answer, updatesSinceRequest }) => setStatus(updatesSinceRequest.at(-1) ?? answer))
      .catch(reportError);
    return unsubscribe;
  }, [reportError]);

  const notice = status?.notice ?? null;
  useEffect(() => {
    if (!notice) return;
    if (notice.isError) reportError(notice.message);
    else showNotice(notice.message);
    window.agentFleet.dismissUpdateNotice().catch(reportError);
  }, [notice, reportError, showNotice]);

  const error = status?.error ?? null;
  useEffect(() => {
    if (error && !isDialogOpenNow.current) reportError(error);
  }, [error, reportError]);

  const checkNow = useCallback(() => {
    setIsChecking(true);
    window.agentFleet
      .checkForUpdates()
      .then((checked) => {
        if (checked.ok) showNotice(describeCheck(checked.result));
        else reportError(checked.error);
      })
      .catch(reportError)
      .finally(() => setIsChecking(false));
  }, [reportError, showNotice]);

  return { status, isDialogOpen, isChecking, openDialog, closeDialog, checkNow };
}
