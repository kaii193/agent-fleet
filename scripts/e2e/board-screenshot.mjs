import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const APP_DIR = join(ROOT, "packages", "app");
const WORK = join(tmpdir(), "agent-fleet-board-screenshot");
const PIPE = `\\\\.\\pipe\\agent-fleet-board-${userInfo().username}`;
const DEBUG_PORT = 9334;
const OUT = process.argv[2] ?? join(WORK, "shots");
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_CLAUDE: "agent-fleet-board-no-such-claude",
  AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
  AGENT_FLEET_SWEEP_MINUTES: "0",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "gf-assistant-server");
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "README.md"), "demo\n");
git(repo, "add", "-A");
git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const project = await daemon("addProject", { repoPath: repo });
const base = { homeProjectId: project.id, description: "x", goal: null, mode: { kind: "auto" }, targetBranch: null };
const make = (title, priority, risk, dependsOn = [], hold = true) => daemon("createTask", { ...base, title, priority, risk, dependsOn, hold });
const memory = await make("Bộ nhớ dài hạn chạy được trên prod, có giám sát và bộ đo chất lượng (GFA #31)", "P1", "high");
await make("Xoá sạch dữ liệu Findy khi khách xoá tài khoản, không để dữ liệu sống lại (GFA #32)", "P1", "high", [memory.id]);
const interest = await make("Findy nhớ nhu cầu tìm nhà (interest) và việc khách định làm (pending) (GFA #33)", "P1", null, [memory.id]);
await make("Khách xem, xoá điều Findy nhớ và tắt việc ghi nhớ (GFA #34)", "P1", null, [interest.id]);
await make("Findy không quên phần đầu của cuộc chat dài — rolling summary (GFA #35)", "P2", "medium");
await make("Findy nối mạch với lần trò chuyện trước — digest, khối LẦN TRƯỚC, tìm chuyện cũ (GFA #36)", "P2", null);
const typo = await make("Sửa lỗi chính tả trong README", "P3", "low", [], false);
await sleep(2500);
await make("Cập nhật mục cài đặt trong README sau khi sửa chính tả", "P3", "low", [typo.id], false);
await sleep(2500);

const electron = createRequire(join(APP_DIR, "package.json"))("electron");
const app = spawn(electron, [APP_DIR, `--remote-debugging-port=${DEBUG_PORT}`], { env, stdio: "ignore" });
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
const send = (method, params = {}) =>
  new Promise((done) => {
    const id = nextId++;
    pending.set(id, done);
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true }))?.result?.value;
for (let attempt = 0; attempt < 40 && (await evaluate(`document.querySelector('[data-testid="connection-status"]')?.textContent`)) !== "daemon connected"; attempt++) await sleep(300);
await evaluate(`document.querySelector('[data-testid="tab-tasks"]').click()`);
await sleep(800);
mkdirSync(OUT, { recursive: true });
for (const [name, scheme, width, height] of [["dark-wide", "dark", 1600, 950], ["light-wide", "light", 1600, 950], ["dark-narrow", "dark", 1100, 900]]) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}
console.log(`screenshots in ${OUT}`);
socket.close();
app.kill();
await daemon("shutdown");
