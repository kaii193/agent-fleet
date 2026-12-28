import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { isDaemonListening, requestDaemon } from "./daemon-client.mjs";
import { deleteTemporaryFolder } from "./temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
export const APP_DIR = join(ROOT, "packages", "app");
const BUILT_MAIN = join(APP_DIR, "out", "main", "index.js");
const SOURCE_DIRS = [join(APP_DIR, "src"), join(ROOT, "packages", "shared", "src")];
export const DAEMON_ENTRY = join(ROOT, "packages", "daemon", "src", "main.ts");
const EXIT_TIMEOUT_MS = 10_000;
const UNREACHABLE_RELEASES = "http://127.0.0.1:9/releases";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function waitUntil(description, produce, timeoutMs = 20_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await produce();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function newestSourceTime(directory) {
  return Math.max(...readdirSync(directory, { recursive: true }).map((name) => statSync(join(directory, name)).mtimeMs));
}

export async function buildAppWhenOutdated() {
  if (existsSync(BUILT_MAIN) && statSync(BUILT_MAIN).mtimeMs > Math.max(...SOURCE_DIRS.map(newestSourceTime))) return;
  console.log("Building the app…");
  await promisify(execFile)(process.execPath, [join(APP_DIR, "node_modules", "electron-vite", "bin", "electron-vite.js"), "build"], { cwd: APP_DIR });
}

export function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

export function isolatedEnvironment(dataDir, pipe, extra) {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_") && name !== "ELECTRON_RUN_AS_NODE" && name !== "ELECTRON_RENDERER_URL");
  return {
    ...Object.fromEntries(inherited),
    AGENT_FLEET_DATA_DIR: dataDir,
    AGENT_FLEET_PIPE: pipe,
    AGENT_FLEET_SKILLS_DIR: join(dataDir, "skills"),
    AGENT_FLEET_CLAUDE: "agent-fleet-no-such-claude",
    AGENT_FLEET_GH: "agent-fleet-no-such-gh",
    AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
    AGENT_FLEET_SWEEP_MINUTES: "0",
    AGENT_FLEET_PR_REVIEW_MINUTES: "0",
    AGENT_FLEET_UPDATE_TEST_API: UNREACHABLE_RELEASES,
    ...extra,
  };
}

export function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), EXIT_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      done(true);
    });
  });
}

function startRecordingRelay(relayPipe, daemonPipe, changeTask, swallowedMethods) {
  const requests = [];
  const sockets = new Set();
  const clients = new Set();
  const changeReply = (line) => {
    const message = JSON.parse(line);
    const request = message.id === undefined ? undefined : requests.findLast((candidate) => candidate.id === message.id && candidate.ok === null);
    if (request) Object.assign(request, { ok: message.ok, error: message.error });
    if (message.task) message.task = changeTask(message.task);
    if (Array.isArray(message.result)) message.result = message.result.map((entry) => (entry?.stage ? changeTask(entry) : entry));
    return JSON.stringify(message);
  };
  // readline raises an error of its socket again on its own interface, where nobody listening ends the
  // script: the app is stopped while an answer is on its way. The sockets below handle the error.
  const linesOf = (socket) => createInterface({ input: socket }).on("error", () => undefined);
  const server = createServer((client) => {
    const upstream = connect(daemonPipe);
    clients.add(client);
    client.on("close", () => clients.delete(client));
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    linesOf(client).on("line", (line) => {
      const request = JSON.parse(line);
      requests.push({ ...request, ok: null });
      if (swallowedMethods.has(request.method)) return;
      upstream.write(`${line}\n`);
    });
    linesOf(upstream).on("line", (line) => client.write(`${changeReply(line)}\n`));
  });
  const sendToApp = (notification) => {
    for (const client of clients) client.write(`${JSON.stringify(notification)}\n`);
  };
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(relayPipe, () => done({ requests, sendToApp, stop }));
  });
}

async function openMainProcess(port) {
  const [target] = await waitUntil("the app's main process", async () => (await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null))?.json(), 60_000, 300);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error("The debug connection to the main process failed"));
  });
  const pending = new Map();
  let nextId = 1;
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  const evaluate = async (expression) => {
    const id = nextId++;
    const response = await new Promise((done) => {
      pending.set(id, done);
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true, includeCommandLineAPI: true } }));
    });
    const failure = response.result?.exceptionDetails;
    if (response.error || failure) throw new Error(`In the main process: ${response.error?.message ?? failure.exception?.description ?? failure.text}`);
    return response.result.result.value;
  };
  return { evaluate, close: () => socket.close() };
}

async function connectToWindow(port) {
  const target = await waitUntil(
    "the app window",
    async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
      return response && (await response.json()).find((entry) => entry.type === "page");
    },
    60_000,
    300,
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error("The debug connection to the app failed"));
  });
  return socket;
}

export async function openPage(port, shotsDir) {
  const socket = await connectToWindow(port);
  const pending = new Map();
  const events = [];
  let nextId = 1;
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.method) events.push(data);
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = await new Promise((done) => {
      pending.set(id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (response.error) throw new Error(`${method} failed: ${response.error.message}`);
    return response.result;
  };
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`In the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  };
  const emulateSystemTheme = (theme) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  const selector = (testId) => JSON.stringify(`[data-testid="${testId}"]`);
  await send("Page.enable");
  return {
    evaluate,
    send,
    events,
    centerOf: (cssSelector) =>
      evaluate(`(() => {
        const box = document.querySelector(${JSON.stringify(cssSelector)}).getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`),
    close: () => socket.close(),
    quitApp: () => socket.send(JSON.stringify({ id: nextId++, method: "Browser.close" })),
    emulateSystemTheme,
    followRealSystemTheme: () => send("Emulation.setEmulatedMedia", { features: [] }),
    runOnEveryNewDocument: (source) => send("Page.addScriptToEvaluateOnNewDocument", { source }),
    startReload: () => send("Page.reload"),
    accessibilityOf: async (testId) => {
      const { result } = await send("Runtime.evaluate", { expression: `document.querySelector(${selector(testId)})` });
      const { nodes } = await send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
      return { role: nodes[0].role?.value, name: nodes[0].name?.value, value: nodes[0].value?.value };
    },
    exists: (testId) => evaluate(`Boolean(document.querySelector(${selector(testId)}))`),
    text: (testId) => evaluate(`document.querySelector(${selector(testId)})?.textContent ?? null`),
    click: (testId) => evaluate(`document.querySelector(${selector(testId)}).click()`),
    type: (testId, value) =>
      evaluate(`(() => {
        const field = document.querySelector(${selector(testId)});
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      })()`),
    press: (key, code) => send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code }),
    resize: async (width, height, theme) => {
      await emulateSystemTheme(theme);
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
    },
    shoot: async (name, clip) => {
      const { data } = await send("Page.captureScreenshot", { format: "png", ...(clip && { clip: { ...clip, scale: 1 } }) });
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(data, "base64"));
    },
  };
}

export function deleteFolder(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.log(`Could not delete ${path}: ${error.message}`);
  }
}

export async function withIsolatedApp({ name, projects, createState, environment = {}, shotsDir, changeTask = (task) => task, swallowedMethods = new Set(), viewport }, use) {
  const work = mkdtempSync(join(tmpdir(), `agent-fleet-${name}-`));
  const dataDir = join(work, "data");
  const daemonPipe = `\\\\.\\pipe\\agent-fleet-${name}-${process.pid}`;
  const relayPipe = `${daemonPipe}-relay`;
  const samples = projects.map((project) => ({ ...project, repoPath: join(work, project.name) }));
  for (const directory of [dataDir, shotsDir, ...samples.map((project) => project.repoPath)]) mkdirSync(directory, { recursive: true });
  const sandbox = { work, dataDir, projects: samples };
  writeFileSync(join(dataDir, "state.json"), JSON.stringify({ projects: samples, ...createState(sandbox) }));
  const daemon = (method, params = {}) => requestDaemon(daemonPipe, method, params);
  let daemonProcess = null;
  let app = null;
  let page = null;
  let relay = null;
  const startDaemon = async () => {
    daemonProcess = spawn(process.execPath, [DAEMON_ENTRY], { env: isolatedEnvironment(dataDir, daemonPipe, environment), stdio: "ignore" });
    await waitUntil(`the ${name} daemon`, () => isDaemonListening(daemonPipe));
  };
  const stopDaemon = async () => {
    if (!daemonProcess) return;
    await daemon("shutdown").catch(() => undefined);
    if (!(await waitForExit(daemonProcess))) daemonProcess.kill();
    daemonProcess = null;
  };
  const waitForConnection = () => waitUntil("daemon connected", async () => (await page.text("connection-status")) === "daemon connected", 30_000);
  const reloadPage = async () => {
    await page.evaluate("window.isBeforeReload = true");
    await page.startReload();
    await waitUntil("the page to reload", () => page.evaluate("window.isBeforeReload === undefined").catch(() => false));
    await waitForConnection();
  };
  const restartDaemon = async () => {
    await stopDaemon();
    await waitUntil("the app to notice", async () => (await page.text("connection-status")) === "daemon disconnected");
    await startDaemon();
    await page.evaluate(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Reconnect").click()`);
    await waitForConnection();
  };
  let openMain = null;
  const startApp = async () => {
    const [port, mainPort] = [await freePort(), await freePort()];
    openMain = () => openMainProcess(mainPort);
    const electron = createRequire(join(APP_DIR, "package.json"))("electron");
    const switches = [`--inspect=127.0.0.1:${mainPort}`, `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, "user-data")}`, "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
    app = spawn(electron, [APP_DIR, ...switches], { env: isolatedEnvironment(dataDir, relayPipe, environment), stdio: "ignore" });
    page = await openPage(port, shotsDir);
    await waitForConnection();
    await page.resize(viewport.width, viewport.height, "light");
    return page;
  };
  const stopApp = async () => {
    page?.close();
    page = null;
    if (!app) return;
    app.kill();
    await waitForExit(app);
    app = null;
  };
  const restartApp = async () => {
    page.quitApp();
    if (!(await waitForExit(app))) throw new Error("The app did not quit");
    page.close();
    page = null;
    app = null;
    return startApp();
  };
  try {
    await startDaemon();
    relay = await startRecordingRelay(relayPipe, daemonPipe, changeTask, swallowedMethods);
    await startApp();
    await use({ ...sandbox, page, daemon, requests: relay.requests, sendToApp: relay.sendToApp, restartDaemon, restartApp, reloadPage, openMain: () => openMain() });
  } finally {
    await stopApp();
    relay?.stop();
    await stopDaemon();
    await sleep(500);
    await deleteTemporaryFolder(work);
  }
}
