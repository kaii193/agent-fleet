import { rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { buildDaemonPipePath, isDaemonMethodName, type DaemonNotification, type UpdateReadiness } from "@agent-fleet/shared";
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from "electron";
import { IPC_CHANNELS, isThemeChoice, isUpdateMode, type DaemonConnectionStatus, type IpcResult, type UpdateStatus } from "../ipc-contract";
import type { DaemonClient, DaemonClientCallbacks } from "./daemon-client";
import { connectOrLaunchDaemon, connectWhenListening, isDaemonListening, isProcessAlive } from "./daemon-connection";
import { downloadInstaller, verifyInstaller } from "./update/installer-download";
import { PendingUpdateFile } from "./update/pending-update";
import { fetchReleases, pickNewestRelease } from "./update/releases";
import { startInstaller } from "./update/start-installer";
import { backUpState } from "./update/state-backup";
import { UpdateController } from "./update/update-controller";
import { installerNameOf, readUpdateSource } from "./update/update-source";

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

const dataDirectory = process.env["AGENT_FLEET_DATA_DIR"] ?? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "agent-fleet");
const tasksDirectory = join(dataDirectory, "tasks");
const OPENABLE_EXTENSIONS = [".md", ".diff"];

const SHUTDOWN_WAIT_MS = 15_000;
const SHUTDOWN_POLL_MS = 300;
const LATE_EXIT_WATCH_MS = 60_000;
const READINESS_TIMEOUT_MS = 10_000;
const iconPath = app.isPackaged ? join(process.resourcesPath, "icon.png") : join(app.getAppPath(), "build", "icon.png");

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let daemonClient: DaemonClient | null = null;
let connectionStatus: DaemonConnectionStatus = "disconnected";
let reconnectsUntil = 0;
let isUpdateQuitting = false;

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function setConnectionStatus(status: DaemonConnectionStatus): void {
  connectionStatus = status;
  sendToRenderer(IPC_CHANNELS.status, status);
}

const daemonCallbacks: DaemonClientCallbacks = {
  onNotification: (notification: DaemonNotification) => sendToRenderer(IPC_CHANNELS.notification, notification),
  onDisconnected: (client) => {
    if (client !== daemonClient) return;
    daemonClient = null;
    setConnectionStatus("disconnected");
    if (Date.now() < reconnectsUntil) void connectToDaemon();
  },
  onProtocolError: (message) => console.error(message),
};

async function openConnection(connect: () => Promise<DaemonClient | null>): Promise<void> {
  if (connectionStatus !== "disconnected") return;
  setConnectionStatus("connecting");
  try {
    daemonClient = await connect();
    setConnectionStatus(daemonClient ? "connected" : "disconnected");
  } catch (error) {
    console.error("Failed to connect to the agent-fleet daemon", error);
    setConnectionStatus("disconnected");
  }
}

function connectToDaemon(): Promise<void> {
  return openConnection(() => connectOrLaunchDaemon(pipePath, daemonEntryPath, daemonCallbacks));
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
async function stopDaemon(daemonPid: number | null = null): Promise<boolean> {
  const client = daemonClient;
  if (!client) return daemonPid === null || !isProcessAlive(daemonPid);
  reconnectsUntil = 0;
  const isRunning = () => daemonClient !== null || (daemonPid !== null && isProcessAlive(daemonPid));
  client.request("shutdown", {}).catch(() => undefined);
  const deadline = Date.now() + SHUTDOWN_WAIT_MS;
  while (isRunning() && Date.now() < deadline) await delay(SHUTDOWN_POLL_MS);
  const isStopped = !isRunning();
  client.close();
  daemonClient = null;
  setConnectionStatus("disconnected");
  return isStopped;
}

async function askForReadiness(method: "getUpdateReadiness" | "holdNewWork", params: { isHeld?: boolean }): Promise<UpdateReadiness | null> {
  if (!daemonClient) await openConnection(() => connectWhenListening(pipePath, daemonCallbacks));
  if (!daemonClient) {
    if (await isDaemonListening(pipePath)) throw new Error("the daemon is running but the app could not connect to it");
    return null;
  }
  const answer = await Promise.race([daemonClient.request(method, params), delay(READINESS_TIMEOUT_MS)]);
  if (answer === undefined) throw new Error("the daemon did not answer");
  return answer as UpdateReadiness;
}

async function recoverDaemon(): Promise<void> {
  reconnectsUntil = Date.now() + LATE_EXIT_WATCH_MS;
  await connectToDaemon();
}

function createUpdateController(): UpdateController {
  const source = readUpdateSource({ isPackaged: app.isPackaged, appVersion: app.getVersion(), environment: process.env });
  const downloadsDirectory = join(app.getPath("userData"), "updates");
  const reportError = (message: string, error: unknown) => console.error(message, error);
  return new UpdateController({
    currentVersion: source.currentVersion,
    canInstall: source.canInstall,
    daemon: {
      getReadiness: () => askForReadiness("getUpdateReadiness", {}),
      holdNewWork: (isHeld) => askForReadiness("holdNewWork", { isHeld }),
      stop: async (daemonPid) => (await stopDaemon(daemonPid)) && !(await isDaemonListening(pipePath)),
      recover: recoverDaemon,
    },
    pending: new PendingUpdateFile(join(app.getPath("userData"), "update-pending.json")),
    findNewestRelease: async () => pickNewestRelease(await fetchReleases(source.releasesUrl), source.currentVersion),
    download: (release, signal, onProgress) => downloadInstaller({ release, source, directory: downloadsDirectory, signal, onProgress }),
    verify: verifyInstaller,
    backUpState: (from, to) => backUpState({ statePath: join(dataDirectory, "state.json"), from, to, now: new Date(), reportError }),
    startInstaller: (path) => startInstaller(path, source.installerScript),
    installerPathOf: (version) => join(downloadsDirectory, installerNameOf(version)),
    removeDownloads: () => rm(downloadsDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }),
    quit: () => {
      isUpdateQuitting = true;
      app.quit();
    },
    onStatus: (status: UpdateStatus) => sendToRenderer(IPC_CHANNELS.updateStatus, status),
    reportError,
  });
}

const updates = createUpdateController();

async function restartDaemon(): Promise<IpcResult<null>> {
  if (updates.isInstalling()) return { ok: false, error: "An update is being installed; the daemon starts again after it" };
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

async function quitApp(withDaemon: boolean): Promise<void> {
  if (updates.isInstalling()) return;
  await updates.cancel();
  isQuitting = true;
  if (withDaemon) await stopDaemon();
  daemonClient?.close();
  app.quit();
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
      { label: "Thoát (agent vẫn chạy)", click: () => void quitApp(false) },
      { label: "Thoát và dừng daemon", click: () => void quitApp(true) },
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

async function checkForUpdates(): Promise<IpcResult<UpdateStatus>> {
  try {
    return { ok: true, result: await updates.check() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function startUpdate(version: unknown, mode: unknown): IpcResult<null> {
  if (typeof version !== "string") return { ok: false, error: "The version to install must be a string" };
  if (!isUpdateMode(mode)) return { ok: false, error: `Unknown update mode ${String(mode)}` };
  try {
    updates.start(version, mode);
    return { ok: true, result: null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.getUpdateStatus, () => updates.getStatus());
  ipcMain.handle(IPC_CHANNELS.checkForUpdates, () => checkForUpdates());
  ipcMain.handle(IPC_CHANNELS.startUpdate, (_event, version: unknown, mode: unknown) => startUpdate(version, mode));
  ipcMain.handle(IPC_CHANNELS.cancelUpdate, () => updates.cancel());
  ipcMain.handle(IPC_CHANNELS.dismissUpdateNotice, () => updates.dismissNotice());
  ipcMain.handle(IPC_CHANNELS.showWindow, () => showMainWindow());
  ipcMain.handle(IPC_CHANNELS.setAttention, (_event, attention: unknown) => showAttention(attention));
  ipcMain.handle(IPC_CHANNELS.restartDaemon, () => restartDaemon());
  ipcMain.handle(IPC_CHANNELS.request, (_event, method: unknown, params: unknown) => forwardRequest(method, params));
  ipcMain.handle(IPC_CHANNELS.getStatus, () => connectionStatus);
  ipcMain.handle(IPC_CHANNELS.reconnect, () => (updates.isInstalling() ? undefined : connectToDaemon()));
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
  await updates.reportPreviousUpdate();
  await createMainWindow();
  updates.startChecking();
  await connectToDaemon();
}

app.on("window-all-closed", () => {
  if (isQuitting) app.quit();
});

app.on("before-quit", (event) => {
  if (updates.isInstalling() && !isUpdateQuitting) {
    event.preventDefault();
    return;
  }
  isQuitting = true;
});

if (app.isPackaged) app.setAppUserModelId(APP_ID);

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", showMainWindow);
  app.whenReady().then(startApp).catch(exitWithStartupError);
} else {
  app.quit();
}
