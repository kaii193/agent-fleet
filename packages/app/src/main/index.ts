import { homedir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { buildDaemonPipePath, isDaemonMethodName, type DaemonNotification } from "@agent-fleet/shared";
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from "electron";
import { IPC_CHANNELS, isThemeChoice, type DaemonConnectionStatus, type IpcResult } from "../ipc-contract";
import type { DaemonClient } from "./daemon-client";
import { connectOrLaunchDaemon } from "./daemon-connection";

const MAIN_WINDOW_WIDTH = 1280;
const MAIN_WINDOW_HEIGHT = 860;
const APP_TITLE = "Agent Fleet";
const APP_ID = "com.kaii193.agent-fleet";
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_BADGE_LENGTH = 100_000;

const pipePath = process.env["AGENT_FLEET_PIPE"] ?? buildDaemonPipePath(userInfo().username);
const daemonEntryPath = app.isPackaged
  ? join(process.resourcesPath, "services", "daemon.mjs")
  : join(app.getAppPath(), "..", "daemon", "src", "main.ts");

const tasksDirectory = join(process.env["AGENT_FLEET_DATA_DIR"] ?? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "agent-fleet"), "tasks");
const OPENABLE_EXTENSIONS = [".md", ".diff"];

const SHUTDOWN_WAIT_MS = 15_000;
const SHUTDOWN_POLL_MS = 300;
const iconPath = app.isPackaged ? join(process.resourcesPath, "icon.png") : join(app.getAppPath(), "build", "icon.png");

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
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

function setWindowTheme(choice: unknown): IpcResult<null> {
  if (!isThemeChoice(choice)) return { ok: false, error: `Unknown theme ${String(choice)}` };
  nativeTheme.themeSource = choice;
  return { ok: true, result: null };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((done) => setTimeout(done, milliseconds));
}

// Asks the daemon to shut down (its agents stop; their tasks resume from the same step when it
// starts again) and waits until it has let go of the pipe.
async function stopDaemon(): Promise<void> {
  const client = daemonClient;
  if (!client) return;
  await client.request("shutdown", {}).catch(() => undefined);
  const deadline = Date.now() + SHUTDOWN_WAIT_MS;
  while (daemonClient && Date.now() < deadline) await delay(SHUTDOWN_POLL_MS);
  client.close();
  daemonClient = null;
  setConnectionStatus("disconnected");
}

async function restartDaemon(): Promise<IpcResult<null>> {
  try {
    await stopDaemon();
    await connectToDaemon();
    return connectionStatus === "connected" ? { ok: true, result: null } : { ok: false, error: "The daemon did not come back; use Reconnect to try again" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quitApp(withDaemon: boolean): void {
  isQuitting = true;
  const finish = () => {
    daemonClient?.close();
    app.quit();
  };
  if (withDaemon) stopDaemon().finally(finish);
  else finish();
}

// Closing the window only hides it: the app keeps running in the tray, and the daemon and its
// agents keep working either way. Quitting is a tray choice, with or without stopping the daemon.
function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip(APP_TITLE);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Mở Agent Fleet", click: showMainWindow },
      { label: "Khởi động lại daemon", click: () => void restartDaemon() },
      { type: "separator" },
      { label: "Thoát (agent vẫn chạy)", click: () => quitApp(false) },
      { label: "Thoát và dừng daemon", click: () => quitApp(true) },
    ]),
  );
  tray.on("click", showMainWindow);
}

function showAttention(attention: unknown): IpcResult<null> {
  const { count, badge } = (attention ?? {}) as { count?: unknown; badge?: unknown };
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return { ok: false, error: "The number of things that need you must be a whole number from 0" };
  const isBadgeValid = badge === null || (typeof badge === "string" && badge.startsWith(PNG_DATA_URL_PREFIX) && badge.length <= MAX_BADGE_LENGTH);
  if (!isBadgeValid) return { ok: false, error: "The tray badge must be a small PNG image" };
  if (!tray) return { ok: false, error: "The tray icon is not ready" };
  const badgeImage = count > 0 && typeof badge === "string" ? nativeImage.createFromDataURL(badge) : null;
  tray.setImage(badgeImage && !badgeImage.isEmpty() ? badgeImage : nativeImage.createFromPath(iconPath));
  tray.setToolTip(count > 0 ? `${APP_TITLE}: ${count} việc cần bạn` : APP_TITLE);
  return { ok: true, result: null };
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.showWindow, () => showMainWindow());
  ipcMain.handle(IPC_CHANNELS.setAttention, (_event, attention: unknown) => showAttention(attention));
  ipcMain.handle(IPC_CHANNELS.restartDaemon, () => restartDaemon());
  ipcMain.handle(IPC_CHANNELS.request, (_event, method: unknown, params: unknown) => forwardRequest(method, params));
  ipcMain.handle(IPC_CHANNELS.getStatus, () => connectionStatus);
  ipcMain.handle(IPC_CHANNELS.reconnect, () => connectToDaemon());
  ipcMain.handle(IPC_CHANNELS.openTaskFile, (_event, path: unknown) => openTaskFile(path));
  ipcMain.handle(IPC_CHANNELS.setWindowTheme, (_event, choice: unknown) => setWindowTheme(choice));
}

async function createMainWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: MAIN_WINDOW_WIDTH,
    height: MAIN_WINDOW_HEIGHT,
    title: APP_TITLE,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow?.hide();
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
  createTray();
  await createMainWindow();
  await connectToDaemon();
}

app.on("window-all-closed", () => {
  if (isQuitting) app.quit();
});

app.on("before-quit", () => {
  isQuitting = true;
});

if (app.isPackaged) app.setAppUserModelId(APP_ID);

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", showMainWindow);
  app.whenReady().then(startApp).catch(exitWithStartupError);
} else {
  app.quit();
}
