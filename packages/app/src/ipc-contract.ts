import type { DaemonMethodName, DaemonMethods, DaemonNotification } from "@agent-fleet/shared";

export type DaemonConnectionStatus = "connecting" | "connected" | "disconnected";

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
  notification: "daemon:notification",
  status: "daemon:status",
} as const;
