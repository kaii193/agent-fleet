import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC_CHANNELS, type AgentFleetApi } from "../ipc-contract";

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const agentFleetApi: AgentFleetApi = {
  request: (method, params) => ipcRenderer.invoke(IPC_CHANNELS.request, method, params),
  getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getStatus),
  reconnect: () => ipcRenderer.invoke(IPC_CHANNELS.reconnect),
  openTaskFile: (path) => ipcRenderer.invoke(IPC_CHANNELS.openTaskFile, path),
  restartDaemon: () => ipcRenderer.invoke(IPC_CHANNELS.restartDaemon),
  showWindow: () => ipcRenderer.invoke(IPC_CHANNELS.showWindow),
  setAttention: (attention) => ipcRenderer.invoke(IPC_CHANNELS.setAttention, attention),
  setWindowTheme: (choice) => ipcRenderer.invoke(IPC_CHANNELS.setWindowTheme, choice),
  getUpdateStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getUpdateStatus),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  startUpdate: (version, mode) => ipcRenderer.invoke(IPC_CHANNELS.startUpdate, version, mode),
  cancelUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.cancelUpdate),
  dismissUpdateNotice: () => ipcRenderer.invoke(IPC_CHANNELS.dismissUpdateNotice),
  onUpdateStatus: (listener) => subscribe(IPC_CHANNELS.updateStatus, listener),
  onNotification: (listener) => subscribe(IPC_CHANNELS.notification, listener),
  onStatus: (listener) => subscribe(IPC_CHANNELS.status, listener),
};

contextBridge.exposeInMainWorld("agentFleet", agentFleetApi);
