import type { DaemonMethodName, DaemonMethods, DaemonNotification } from "@agent-fleet/shared";

export type DaemonConnectionStatus = "connecting" | "connected" | "disconnected";

export const THEME_CHOICES = ["light", "dark", "system"] as const;

export type ThemeChoice = (typeof THEME_CHOICES)[number];

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return (THEME_CHOICES as readonly unknown[]).includes(value);
}

export const UPDATE_MODES = ["when-idle", "now"] as const;

export type UpdateMode = (typeof UPDATE_MODES)[number];

export function isUpdateMode(value: unknown): value is UpdateMode {
  return (UPDATE_MODES as readonly unknown[]).includes(value);
}

export type UpdatePhase = "idle" | "downloading" | "waiting" | "installing";

export interface UpdateStatus {
  currentVersion: string;
  canInstall: boolean;
  latest: { version: string; notes: string } | null;
  phase: UpdatePhase;
  progressPercent: number;
  waitingFor: { runningTasks: number; otherRuns: number } | null;
  error: string | null;
  notice: { message: string; isError: boolean } | null;
}

export type IpcResult<T> = { ok: true; result: T } | { ok: false; error: string };

export interface Attention {
  count: number;
  badge: string | null;
}

export interface AgentFleetApi {
  request<Method extends DaemonMethodName>(
    method: Method,
    params: DaemonMethods[Method]["params"],
  ): Promise<IpcResult<DaemonMethods[Method]["result"]>>;
  getStatus(): Promise<DaemonConnectionStatus>;
  reconnect(): Promise<void>;
  openTaskFile(path: string): Promise<IpcResult<null>>;
  restartDaemon(): Promise<IpcResult<null>>;
  showWindow(): Promise<void>;
  setAttention(attention: Attention): Promise<IpcResult<null>>;
  setWindowTheme(choice: ThemeChoice): Promise<IpcResult<null>>;
  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<IpcResult<UpdateStatus>>;
  startUpdate(version: string, mode: UpdateMode): Promise<IpcResult<null>>;
  cancelUpdate(): Promise<void>;
  dismissUpdateNotice(): Promise<void>;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
  onNotification(listener: (notification: DaemonNotification) => void): () => void;
  onStatus(listener: (status: DaemonConnectionStatus) => void): () => void;
}

export const IPC_CHANNELS = {
  request: "daemon:request",
  getStatus: "daemon:get-status",
  reconnect: "daemon:reconnect",
  openTaskFile: "app:open-task-file",
  restartDaemon: "daemon:restart",
  showWindow: "app:show-window",
  setAttention: "app:set-attention",
  setWindowTheme: "app:set-window-theme",
  getUpdateStatus: "update:get-status",
  checkForUpdates: "update:check",
  startUpdate: "update:start",
  cancelUpdate: "update:cancel",
  dismissUpdateNotice: "update:dismiss-notice",
  updateStatus: "update:status",
  notification: "daemon:notification",
  status: "daemon:status",
} as const;
