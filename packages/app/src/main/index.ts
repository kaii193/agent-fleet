import { homedir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { buildDaemonPipePath, isDaemonMethodName, type DaemonNotification } from "@agent-fleet/shared";
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { IPC_CHANNELS, type DaemonConnectionStatus, type IpcResult } from "../ipc-contract";
import type { DaemonClient } from "./daemon-client";
import { connectOrLaunchDaemon } from "./daemon-connection";

const MAIN_WINDOW_WIDTH = 1280;
const MAIN_WINDOW_HEIGHT = 860;
const APP_TITLE = "Agent Fleet";

const pipePath = process.env["AGENT_FLEET_PIPE"] ?? buildDaemonPipePath(userInfo().username);
const daemonEntryPath = app.isPackaged
  ? join(process.resourcesPath, "services", "daemon.mjs")
  : join(app.getAppPath(), "..", "daemon", "src", "main.ts");

const tasksDirectory = join(process.env["AGENT_FLEET_DATA_DIR"] ?? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "agent-fleet"), "tasks");
const OPENABLE_EXTENSIONS = [".md", ".diff"];

let mainWindow: BrowserWindow | null = null;
let daemonClient: DaemonClient | null = null;
let connectionStatus: DaemonConnectionStatus = "disconnected";

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function setConnectionStatus(status: DaemonConnectionStatus): void {
  connectionStatus = status;
  sendToRenderer(IPC_CHANNELS.status, status);
}

async function connectToDaemon(): Promise<void> {
  if (connectionStatus !== "disconnected") return;
  setConnectionStatus("connecting");
  try {
    daemonClient = await connectOrLaunchDaemon(pipePath, daemonEntryPath, {
      onNotification: (notification: DaemonNotification) => sendToRenderer(IPC_CHANNELS.notification, notification),
      onDisconnected: () => {
        daemonClient = null;
        setConnectionStatus("disconnected");
      },
      onProtocolError: (message) => console.error(message),
    });
    setConnectionStatus("connected");
  } catch (error) {
    console.error("Failed to connect to the agent-fleet daemon", error);
    setConnectionStatus("disconnected");
  }
}

async function forwardRequest(method: unknown, params: unknown): Promise<IpcResult<unknown>> {
  if (!isDaemonMethodName(method)) return { ok: false, error: `Unknown daemon method ${String(method)}` };
  if (!daemonClient) return { ok: false, error: "Not connected to the agent-fleet daemon" };
  try {
    return { ok: true, result: await daemonClient.request(method, params) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function openTaskFile(path: unknown): Promise<IpcResult<null>> {
  if (typeof path !== "string") return { ok: false, error: "The file path must be a string" };
  const target = resolve(path);
  const inside = relative(tasksDirectory, target);
  const isTaskFile = inside !== "" && !inside.startsWith("..") && !isAbsolute(inside) && OPENABLE_EXTENSIONS.some((extension) => target.toLowerCase().endsWith(extension));
  if (!isTaskFile) return { ok: false, error: `Only task documents under ${tasksDirectory} can be opened, not ${path}` };
  const failure = await shell.openPath(target);
  return failure ? { ok: false, error: `Could not open ${target}: ${failure}` } : { ok: true, result: null };
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.request, (_event, method: unknown, params: unknown) => forwardRequest(method, params));
  ipcMain.handle(IPC_CHANNELS.getStatus, () => connectionStatus);
  ipcMain.handle(IPC_CHANNELS.reconnect, () => connectToDaemon());
  ipcMain.handle(IPC_CHANNELS.openTaskFile, (_event, path: unknown) => openTaskFile(path));
}

async function createMainWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: MAIN_WINDOW_WIDTH,
    height: MAIN_WINDOW_HEIGHT,
    title: APP_TITLE,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  const rendererDevServerUrl = process.env["ELECTRON_RENDERER_URL"];
  if (rendererDevServerUrl) {
    await mainWindow.loadURL(rendererDevServerUrl);
    return;
  }
  await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
}

function exitWithStartupError(error: unknown): void {
  console.error("Failed to start agent-fleet", error);
  app.exit(1);
}

async function startApp(): Promise<void> {
  registerIpcHandlers();
  await createMainWindow();
  await connectToDaemon();
}

app.on("window-all-closed", () => {
  daemonClient?.close();
  app.quit();
});

app.whenReady().then(startApp).catch(exitWithStartupError);
