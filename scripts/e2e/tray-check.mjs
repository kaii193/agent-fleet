import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const APP_DIR = join(ROOT, "packages", "app");
const WORK = join(tmpdir(), "agent-fleet-tray-check");
const DATA = join(WORK, "data");
const PIPE = String.raw`\\.\pipe\agent-fleet-tray-` + userInfo().username;
const DEBUG_PORT = 9338;
const env = { ...process.env, AGENT_FLEET_DATA_DIR: DATA, AGENT_FLEET_PIPE: PIPE, AGENT_FLEET_CLAUDE: "agent-fleet-no-such-claude", AGENT_FLEET_ISSUE_POLL_MINUTES: "0", AGENT_FLEET_SWEEP_MINUTES: "0" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, passed, detail) => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${detail}`);
};

if (await isDaemonListening(PIPE)) {
  await requestDaemon(PIPE, "shutdown", {});
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
const electron = createRequire(join(APP_DIR, "package.json"))("electron");
const userData = join(WORK, "user-data");
const app = spawn(electron, [APP_DIR, `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${userData}`], { env, stdio: "ignore" });
let isAppExited = false;
app.on("exit", () => {
  isAppExited = true;
});
let target;
for (let attempt = 0; attempt < 60 && !target; attempt++) {
  await sleep(500);
  try {
    target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find((entry) => entry.type === "page");
  } catch {
    target = undefined;
  }
}
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((done) => (socket.onopen = done));
let nextId = 1;
const pending = new Map();
socket.onmessage = (message) => {
  const data = JSON.parse(message.data);
  pending.get(data.id)?.(data.result);
};
const send = (method, params = {}) => new Promise((done) => {
  const id = nextId++;
  pending.set(id, done);
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression, awaitPromise = false) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }))?.result?.value;
const status = () => evaluate(`document.querySelector('[data-testid="connection-status"]')?.textContent`);
for (let attempt = 0; attempt < 40 && (await status()) !== "daemon connected"; attempt++) await sleep(300);

const logPath = join(DATA, "daemon.log");
const listeningLines = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter((line) => line.includes("listening on")).length : 0);
const before = listeningLines();
await evaluate(`document.querySelector('[data-testid="tab-agents"]').click()`);
await sleep(800);
const hasButton = await evaluate(`Boolean(document.querySelector('[data-testid="restart-daemon"]'))`);
await evaluate(`window.confirm = () => true; document.querySelector('[data-testid="restart-daemon"]').click(); true`);
let after = before;
for (let attempt = 0; attempt < 60 && after <= before; attempt++) {
  await sleep(500);
  after = listeningLines();
}
for (let attempt = 0; attempt < 40 && (await status()) !== "daemon connected"; attempt++) await sleep(300);
const shutdownLogged = existsSync(logPath) && readFileSync(logPath, "utf8").includes("shutdown requested over IPC");
check("the Restart daemon button in the Agents tab stops the daemon and the app reconnects to a new one", hasButton && shutdownLogged && after === before + 1 && (await status()) === "daemon connected", `button=${hasButton} shutdown logged=${shutdownLogged} listening lines ${before} -> ${after} status=${await status()}`);

execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${app.pid}).CloseMainWindow() | Out-Null`]);
await sleep(2500);
const pagesAfterClose = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json().catch(() => []);
check("closing the window hides it to the tray; the app keeps running and stays connected", !isAppExited && pagesAfterClose.some((entry) => entry.type === "page") && (await isDaemonListening(PIPE)), `app exited=${isAppExited} page still there=${pagesAfterClose.some((entry) => entry.type === "page")} daemon listening=${await isDaemonListening(PIPE)}`);

const second = spawn(electron, [APP_DIR, `--user-data-dir=${userData}`], { env, stdio: "ignore" });
const secondExit = await new Promise((done) => {
  const timer = setTimeout(() => done("still running"), 15000);
  second.on("exit", (code) => {
    clearTimeout(timer);
    done(`exited ${code}`);
  });
});
await sleep(1000);
check("opening the app again while it sits in the tray hands over to the running app instead of starting a second one", secondExit.startsWith("exited") && !isAppExited, `second instance ${secondExit}, first app exited=${isAppExited}`);

socket.close();
app.kill();
await requestDaemon(PIPE, "shutdown", {}).catch(() => undefined);
const failed = results.filter((passed) => !passed).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
