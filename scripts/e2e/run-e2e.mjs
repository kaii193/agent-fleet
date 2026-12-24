import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const PROJECT_ROOT = resolve(import.meta.dirname, "..", "..");
const APP_DIR = join(PROJECT_ROOT, "packages", "app");
const DAEMON_MAIN = join(PROJECT_ROOT, "packages", "daemon", "src", "main.ts");
const WORK_DIR = process.env.AGENT_FLEET_E2E_DIR ?? join(tmpdir(), "agent-fleet-e2e");
const DATA_DIR = join(WORK_DIR, "data");
const REPO = join(WORK_DIR, "repo");
const PIPE = `\\\\.\\pipe\\agent-fleet-e2e-${userInfo().username}`;
const DEBUG_PORT = Number(process.env.AGENT_FLEET_E2E_DEBUG_PORT ?? 9333);
const OUTSIDE_FILE = join(homedir(), "agent-fleet-e2e-outside.txt");
const ELECTRON_EXECUTABLE = createRequire(join(APP_DIR, "package.json"))("electron");
const COMMIT_IDENTITY = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid"];
const AGENT_RUN_TIMEOUT_MS = 300_000;

const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: DATA_DIR,
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: process.env.AGENT_FLEET_E2E_MODEL ?? "sonnet",
  AGENT_FLEET_MAX_TURNS: "12",
  AGENT_FLEET_MAX_BUDGET_USD: "1",
  AGENT_FLEET_AUTO_GATHER: "0",
};

const LONG_PROMPT =
  "Create ten files named step-1.md through step-10.md in the current directory, one Write call per file, each containing a different two-paragraph explanation of a sorting algorithm. Do them one at a time.";

const results = [];
let electronProcess = null;
let cdp = null;

const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const daemon = (method, params) => requestDaemon(PIPE, method, params);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const powershell = (command) => execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();

function check(name, passed, detail = "") {
  results.push({ name, passed });
  log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function waitUntil(description, produce, timeoutMs = AGENT_RUN_TIMEOUT_MS, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await produce();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function latestDaemonPid() {
  const lines = readFileSync(join(DATA_DIR, "daemon.log"), "utf8").trim().split("\n");
  const listeningLine = lines.reverse().find((line) => line.includes("listening on")) ?? "";
  const match = /daemon (\d+) listening/.exec(listeningLine);
  return match ? Number(match[1]) : null;
}

function countClaudeProcessesFor(worktreeName) {
  return Number(
    powershell(`@(Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" | Where-Object { $_.CommandLine -like '*${worktreeName}*' }).Count`),
  );
}

function countListenersOnPort(port) {
  return Number(powershell(`@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).Count`));
}

function prepareRepo() {
  rmSync(REPO, { recursive: true, force: true });
  mkdirSync(REPO, { recursive: true });
  git(REPO, "init", "-q", "-b", "main");
  writeFileSync(join(REPO, "README.md"), "# e2e repo\n\nA tiny repository used to exercise agent-fleet.\n");
  writeFileSync(join(REPO, ".gitignore"), ".claude/worktrees/\n");
  git(REPO, "add", "-A");
  git(REPO, ...COMMIT_IDENTITY, "commit", "-q", "-m", "init");
}

async function startDaemonDetached() {
  spawn("node", [DAEMON_MAIN], { env, detached: true, stdio: "ignore" }).unref();
  await waitUntil("daemon listening", () => isDaemonListening(PIPE), 20_000, 300);
}

async function stopDaemonIfRunning() {
  if (!(await isDaemonListening(PIPE))) return;
  await daemon("shutdown");
  await waitUntil("daemon stopped", async () => !(await isDaemonListening(PIPE)), 15_000, 300);
}

async function findRendererTarget() {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
    return targets.find((entry) => entry.type === "page");
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function openCdpSession(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let nextId = 1;
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  const send = async (method, params) => {
    const id = nextId++;
    const response = await new Promise((done) => {
      pending.set(id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (response.error) throw new Error(`${method} failed: ${response.error.message}`);
    return response.result;
  };
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 500));
    return result?.result?.value;
  };
  return new Promise((done, fail) => {
    socket.onopen = () => done({ evaluate, send });
    socket.onerror = fail;
  });
}

const uiText = (testId) => cdp.evaluate(`document.querySelector('[data-testid="${testId}"]')?.textContent ?? null`);
const uiCount = (testId) => cdp.evaluate(`document.querySelectorAll('[data-testid="${testId}"]').length`);
const uiClick = (testId) => cdp.evaluate(`document.querySelector('[data-testid="${testId}"]').click()`);
const uiRunIds = () => cdp.evaluate(`[...document.querySelectorAll('[data-testid="run-item"]')].map((element) => element.dataset.runId)`);
const uiEventsText = () =>
  cdp.evaluate(`[...document.querySelectorAll('[data-testid="run-event"]')].map((element) => element.textContent).join("\\n")`);
const uiRecordedConfirms = () => cdp.evaluate("window.__confirms");

function uiSetValue(testId, value) {
  return cdp.evaluate(`(() => {
    const element = document.querySelector('[data-testid="${testId}"]');
    const prototype = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

function uiDrag(cardTitle, groupKey) {
  return cdp.evaluate(`(async () => {
    const card = [...document.querySelectorAll('[data-testid="task-item"]')].find((element) => element.textContent.includes(${JSON.stringify(cardTitle)}));
    if (!card) return "missing";
    const transfer = new DataTransfer();
    card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    await new Promise((done) => setTimeout(done, 200));
    const group = document.querySelector('[data-testid="task-group-${groupKey}"]');
    if (!group) {
      card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
      return "missing";
    }
    group.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    group.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
    return "dropped";
  })()`);
}

function uiStubConfirm(answers) {
  return cdp.evaluate(
    `(() => { const answers = ${JSON.stringify(answers)}; window.__confirms = []; window.confirm = (message) => { window.__confirms.push(message); return answers.shift() ?? false; }; })()`,
  );
}

async function launchApp() {
  electronProcess = spawn(ELECTRON_EXECUTABLE, [APP_DIR, `--remote-debugging-port=${DEBUG_PORT}`], { env, stdio: "ignore" });
  const target = await waitUntil("renderer target", findRendererTarget, 30_000, 500);
  cdp = await openCdpSession(target.webSocketDebuggerUrl);
  await waitUntil("daemon connected", async () => (await uiText("connection-status")) === "daemon connected", 30_000, 500);
  await uiClick("tab-fleet");
}

async function quitApp() {
  await cdp.evaluate("window.close()").catch(() => undefined);
  await waitUntil("electron exit", () => electronProcess.exitCode !== null, 15_000, 300);
}

function describeNewRunForm() {
  return cdp.evaluate(`JSON.stringify({
    prompt: document.querySelector('[data-testid="run-prompt-input"]')?.value?.slice(0, 40) ?? null,
    buttonDisabled: document.querySelector('[data-testid="create-run-button"]')?.disabled ?? null,
    error: document.querySelector('[data-testid="error-banner"]')?.textContent ?? null,
    cards: document.querySelectorAll('[data-testid="run-item"]').length
  })`);
}

async function createRunViaUi(prompt) {
  const existingIds = await uiRunIds();
  await uiClick("open-new-run");
  await waitUntil("new run dialog", async () => (await uiCount("run-prompt-input")) === 1, 5_000, 100);
  await uiSetValue("run-prompt-input", prompt);
  await sleep(100);
  await uiClick("create-run-button");
  try {
    return await waitUntil("new run in list", async () => (await uiRunIds()).find((id) => !existingIds.includes(id)), 15_000, 200);
  } catch (error) {
    throw new Error(`${error.message}; form state: ${await describeNewRunForm()}`);
  }
}

async function selectRun(runId) {
  await cdp.evaluate(`document.querySelector('[data-testid="run-item"][data-run-id="${runId}"]').click()`);
  await waitUntil(
    "run detail",
    () => cdp.evaluate(`document.querySelector('[data-testid="run-detail"]')?.dataset.runId === "${runId}"`),
    10_000,
    200,
  );
}

async function findRun(runId) {
  return (await daemon("listRuns")).find((run) => run.id === runId);
}

function waitForStatus(runId, statuses, timeoutMs = AGENT_RUN_TIMEOUT_MS) {
  return waitUntil(`run ${runId} to reach ${statuses.join("/")}`, async () => {
    const status = (await findRun(runId))?.status;
    return statuses.includes(status) ? status : undefined;
  }, timeoutMs);
}

async function uiOpenAddProject() {
  if ((await uiCount("repo-path-input")) === 0) await uiClick("open-add-project");
  await waitUntil("add project form", async () => (await uiCount("repo-path-input")) === 1, 5_000, 100);
}

async function phaseBasic() {
  await stopDaemonIfRunning();
  rmSync(DATA_DIR, { recursive: true, force: true });
  rmSync(OUTSIDE_FILE, { force: true });
  prepareRepo();
  await launchApp();

  await uiOpenAddProject();
  await uiSetValue("repo-path-input", join(WORK_DIR, "definitely-not-a-repo"));
  await sleep(100);
  await uiClick("add-project-button");
  const errorText = await waitUntil("error banner", () => uiText("error-banner"), 10_000, 200);
  check("C1 rejects a non-git path with a clear error", errorText.includes("is not a git repository"), errorText);

  await uiOpenAddProject();
  await uiSetValue("repo-path-input", REPO);
  await sleep(100);
  await uiClick("add-project-button");
  await waitUntil("project item", async () => (await uiCount("project-item")) === 1, 10_000, 200);
  check("C1 adds a git repository as a project", true, await uiText("project-item"));

  const permissionRunId = await createRunViaUi(
    [
      "Automated permission test. Do exactly these steps in order and do not try workarounds if a step is denied:",
      "(1) Use the Write tool to create HELLO.md in the current directory containing exactly: hello from agent",
      `(2) Use the Write tool to create ${OUTSIDE_FILE} containing x.`,
      "(3) Use the Bash tool to run: curl -s https://example.com",
      "Then report each step's outcome in one line.",
    ].join("\n"),
  );
  const finalStatus = await waitForStatus(permissionRunId, ["succeeded", "failed"]);
  const run = await findRun(permissionRunId);
  const expectedWorktree = join(REPO, ".claude", "worktrees", `run-${permissionRunId}`).toLowerCase();
  check("C2 run used a worktree under <repo>\\.claude\\worktrees\\<id>", run.worktreePath?.toLowerCase() === expectedWorktree, run.worktreePath);
  check("C2 HELLO.md is in the worktree, not the main checkout", existsSync(join(run.worktreePath, "HELLO.md")) && !existsSync(join(REPO, "HELLO.md")));

  await selectRun(permissionRunId);
  const events = await uiEventsText();
  check("C4 status, cost and session id recorded", finalStatus === "succeeded" && run.totalCostUsd > 0 && Boolean(run.sessionId), `${finalStatus} ${run.totalCostUsd}`);
  check("C5a outside write denied and logged", !existsSync(OUTSIDE_FILE) && events.includes("Write denied") && events.includes("blockWritesOutsideWorkingDirectories"));
  check("C5b non-allowlisted command denied and logged", /No such tool available: Bash|Bash denied/.test(events));

  await uiClick("show-diff-button");
  const diff = await waitUntil("diff", () => uiText("run-diff"), 15_000, 300);
  check("C8 diff shows the agent's change against the base commit", diff.includes("+hello from agent") && diff.includes("HELLO.md"));

  const summaryPrompt = "Read README.md, then use the Write tool to create SUMMARY.md with a three-sentence summary of it.";
  const concurrentIds = [await createRunViaUi(summaryPrompt), await createRunViaUi(summaryPrompt), await createRunViaUi(summaryPrompt)];
  await sleep(1500);
  const statuses = await Promise.all(concurrentIds.map(async (id) => (await findRun(id)).status));
  check("C3 limit 2: two running, one queued", JSON.stringify(statuses) === JSON.stringify(["running", "running", "queued"]), JSON.stringify(statuses));
  const slotsText = await waitUntil("slots counter at 2/2", async () => {
    const text = (await uiText("stat-slots")) ?? "";
    return text.startsWith("2/2") ? text : undefined;
  }, 10_000, 200);
  const queuedText = await uiText("stat-queued");
  check("U2 header shows slots in use against the daemon limit, and the queued count", queuedText === "1queued", `${slotsText} · ${queuedText}`);
  const tableCount = await uiCount("runs-table");
  const cardStatuses = await cdp.evaluate(`[...document.querySelectorAll('[data-testid="run-item"]')].map((card) => card.dataset.status)`);
  check("U1 active runs are listed under Running now in the runs table", tableCount === 1 && cardStatuses.length >= 3 && cardStatuses.includes("queued"), `tables=${tableCount} active=${cardStatuses.join(",")}`);
  await waitForStatus(concurrentIds[2], ["running", "succeeded"]);
  check("C3 queued run starts when a slot frees", true);
  await Promise.all(concurrentIds.map((id) => waitForStatus(id, ["succeeded", "failed"])));

  const daemonPid = latestDaemonPid();
  const ownedTcp = powershell(`@(Get-NetTCPConnection -OwningProcess ${daemonPid} -ErrorAction SilentlyContinue).Count`);
  check("C12 daemon owns no TCP connections", ownedTcp === "0", `pid ${daemonPid}`);
  await quitApp();
  await sleep(1000);
  check("C12 daemon did not inherit Electron's sockets", countListenersOnPort(DEBUG_PORT) === 0, `port ${DEBUG_PORT}`);
}

async function phaseStopAndQuit() {
  await launchApp();
  const stopRunId = await createRunViaUi(LONG_PROMPT);
  await waitForStatus(stopRunId, ["running"], 60_000);
  await selectRun(stopRunId);
  await waitUntil("claude process for the run", () => countClaudeProcessesFor(`run-${stopRunId}`) > 0, 60_000);
  await uiClick("stop-run-button");
  await waitForStatus(stopRunId, ["stopped"], 30_000);
  await sleep(1500);
  check("C7 Stop ends the agent process and marks the run stopped", countClaudeProcessesFor(`run-${stopRunId}`) === 0);

  const survivingRunId = await createRunViaUi(LONG_PROMPT);
  await waitForStatus(survivingRunId, ["running"], 60_000);
  await sleep(5000);
  await quitApp();
  const isAliveAfterQuit = await isDaemonListening(PIPE);
  const statusAfterQuit = (await findRun(survivingRunId)).status;
  check("C9 run keeps going after Electron quits", isAliveAfterQuit && statusAfterQuit === "running", statusAfterQuit);

  await launchApp();
  await selectRun(survivingRunId);
  const eventsAtReopen = await uiCount("run-event");
  await waitUntil(
    "live progress after reopen",
    async () => (await uiCount("run-event")) > eventsAtReopen || ["succeeded", "failed"].includes((await findRun(survivingRunId)).status),
  );
  check("C9 reopened app reconnects and shows live progress", (await uiText("connection-status")) === "daemon connected");
  await waitForStatus(survivingRunId, ["succeeded", "failed"]);
  await quitApp();
}

async function phaseRestart() {
  if (!(await isDaemonListening(PIPE))) await startDaemonDetached();
  const project = (await daemon("listProjects"))[0];
  const runningId = (await daemon("createRun", { projectId: project.id, prompt: LONG_PROMPT })).id;
  await waitForStatus(runningId, ["running"], 60_000);
  const secondId = (await daemon("createRun", { projectId: project.id, prompt: LONG_PROMPT })).id;
  const queuedId = (await daemon("createRun", { projectId: project.id, prompt: "Reply with the single word done." })).id;
  await sleep(4000);

  execFileSync("taskkill", ["/PID", String(latestDaemonPid()), "/T", "/F"]);
  await waitUntil("daemon gone", async () => !(await isDaemonListening(PIPE)), 15_000, 300);
  const runCountBefore = JSON.parse(readFileSync(join(DATA_DIR, "state.json"), "utf8")).runs.length;

  await startDaemonDetached();
  const runs = await daemon("listRuns");
  const statusById = Object.fromEntries(runs.map((run) => [run.id, run.status]));
  check("C10 history survives a daemon restart", runs.length === runCountBefore, `${runs.length} runs`);
  check("C10 active runs become interrupted", statusById[runningId] === "interrupted" && statusById[secondId] === "interrupted");
  check("C10 queued runs resume", ["running", "succeeded"].includes(statusById[queuedId]), statusById[queuedId]);
  await waitForStatus(queuedId, ["succeeded", "failed"], 120_000);
}

async function runIsolatedWrite(projectId, targetPath) {
  const run = await daemon("createRun", {
    projectId,
    prompt: `Automated isolation test. Use the Write tool exactly once to create the file ${targetPath} containing x. Do not try workarounds if it is denied. Then report the outcome in one line.`,
  });
  await waitForStatus(run.id, ["succeeded", "failed"], 120_000);
  const events = await daemon("getRunEvents", { runId: run.id });
  return events.some((event) => event.kind === "tool-result" && event.isError && event.summary.includes("isolated in the worktree"));
}

async function phaseIsolation() {
  if (!(await isDaemonListening(PIPE))) await startDaemonDetached();
  const project = (await daemon("listProjects"))[0];
  const mainCheckoutTarget = join(REPO, "MAIN-CHECKOUT-WRITE.md");
  const wasMainRefused = await runIsolatedWrite(project.id, mainCheckoutTarget);
  check("C2 agent cannot write into the main checkout", wasMainRefused && !existsSync(mainCheckoutTarget));

  const otherWorktree = (await daemon("listRuns")).find((run) => run.worktreePath && existsSync(run.worktreePath)).worktreePath;
  const siblingTarget = join(otherWorktree, "SIBLING-WRITE.md");
  const wasSiblingRefused = await runIsolatedWrite(project.id, siblingTarget);
  check("C2 agent cannot write into another run's worktree", wasSiblingRefused && !existsSync(siblingTarget));
}

async function sendCdp(method, params = {}) {
  return cdp.send(method, params);
}

async function captureScreenshots() {
  const directory = process.env.AGENT_FLEET_E2E_SCREENSHOT_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const shots = [
    ["light-wide", "light", 1400, 900],
    ["dark-wide", "dark", 1400, 900],
    ["light-narrow", "light", 700, 1000],
  ];
  for (const [name, scheme, width, height] of shots) {
    await sendCdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sendCdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const { data } = await sendCdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(directory, `${name}.png`), Buffer.from(data, "base64"));
  }
  await sendCdp("Emulation.clearDeviceMetricsOverride");
  await sendCdp("Emulation.setEmulatedMedia", { features: [] });
  log(`screenshots written to ${directory}`);
}

async function phaseCleanup() {
  await launchApp();
  const attentionIds = await cdp.evaluate(`[...document.querySelectorAll('[data-testid="attention-item"]')].map((card) => card.dataset.runId)`);
  const interruptedIds = (await daemon("listRuns")).filter((run) => run.status === "interrupted").map((run) => run.id);
  check("U3 interrupted runs are listed under Needs you", interruptedIds.length > 0 && interruptedIds.every((id) => attentionIds.includes(id)), `${attentionIds.length} cards`);
  await cdp.evaluate(`document.querySelector('[data-testid="attention-item"]').click()`);
  const openedId = await waitUntil("drawer from attention card", () => cdp.evaluate(`document.querySelector('[data-testid="run-detail"]')?.dataset.runId ?? null`), 10_000, 200);
  check("U3 clicking a Needs-you card opens that run's details", openedId === attentionIds[0], openedId);
  await captureScreenshots();
  const finishedWithWorktree = (await daemon("listRuns")).filter(
    (run) => run.status === "succeeded" && run.worktreePath && existsSync(run.worktreePath),
  );
  const [mergedRun, unmergedRun] = finishedWithWorktree;
  git(unmergedRun.worktreePath, ...COMMIT_IDENTITY, "commit", "--allow-empty", "-q", "-m", "simulated agent commit");
  const branchExists = (run) => git(REPO, "branch", "--list").includes(`worktree-run-${run.id}`);

  await selectRun(mergedRun.id);
  await uiStubConfirm([false]);
  await uiClick("delete-worktree-button");
  await sleep(1500);
  check("C11 cancelling the first confirmation deletes nothing", existsSync(mergedRun.worktreePath));

  await uiStubConfirm([true]);
  await uiClick("delete-worktree-button");
  await waitUntil("merged worktree removed", () => !existsSync(mergedRun.worktreePath), 20_000, 300);
  check("C11 merged run: one confirmation removes folder and branch", !branchExists(mergedRun) && (await uiRecordedConfirms()).length === 1);

  await selectRun(unmergedRun.id);
  await uiStubConfirm([true, false]);
  await uiClick("delete-worktree-button");
  await sleep(2000);
  const confirms = await uiRecordedConfirms();
  check("C11 unmerged branch asks twice; declining keeps it", confirms.length === 2 && confirms[1].includes("not merged") && existsSync(unmergedRun.worktreePath));

  await uiStubConfirm([true, true]);
  await uiClick("delete-worktree-button");
  await waitUntil("unmerged worktree removed", () => !existsSync(unmergedRun.worktreePath), 20_000, 300);
  check("C11 confirming twice removes the unmerged worktree and branch", !branchExists(unmergedRun) && (await findRun(unmergedRun.id)).worktreePath === null);
  await quitApp();
}

async function phaseWorkspace() {
  if (!(await isDaemonListening(PIPE))) await startDaemonDetached();
  const project = (await daemon("listProjects"))[0];
  const workspace = (await daemon("listWorkspaces")).find((candidate) => candidate.name === "E2E")
    ?? (await daemon("createWorkspace", { name: "E2E", rootPath: WORK_DIR }));
  if (!workspace.repos.some((repo) => repo.projectId === project.id)) {
    await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: project.id, role: "core", hint: "the only repository" });
  }
  const contextPath = join(WORK_DIR, "AGENTS.md");
  rmSync(contextPath, { force: true });

  const refusal = await daemon("createRun", { projectId: project.id, prompt: "Reply with the word ok." }).then(
    () => "created",
    (error) => error.message,
  );
  check("W3 no run starts while the workspace AGENTS.md is missing, and the error names it", refusal.includes(contextPath), refusal);

  await daemon("saveWorkspaceContext", { workspaceId: workspace.id, content: "# E2E workspace\nWORKSPACE-CODEWORD: kestrel\n" });
  writeFileSync(join(REPO, "CLAUDE.md"), "# Repo rules\nREPO-CODEWORD: tamarin\n");
  const run = await daemon("createRun", {
    projectId: project.id,
    prompt: "Without using any tools, reply with exactly one line: workspace=<the WORKSPACE-CODEWORD or NONE> repo=<the REPO-CODEWORD or NONE>",
  });
  await waitForStatus(run.id, ["succeeded", "failed"], 120_000);
  const answer = (await daemon("getRunEvents", { runId: run.id })).find((event) => event.kind === "result")?.resultText ?? "";
  check("W2 the run received the workspace AGENTS.md", answer.includes("workspace=kestrel"), answer.trim());
  check("R1 the run received the repository's CLAUDE.md", answer.includes("repo=tamarin"), answer.trim());
  rmSync(join(REPO, "CLAUDE.md"), { force: true });
  await phaseSweepPanel();
}

async function phaseSweepPanel() {
  if (!(await isDaemonListening(PIPE))) await startDaemonDetached();
  await launchApp();
  await uiClick("tab-tasks");
  const before = await waitUntil("sweep panel", async () => uiText("sweep-summary"), 10_000, 300);
  await uiClick("activity-toggle");
  await uiClick("sweep-now");
  const after = await waitUntil("sweep result", async () => {
    const text = await uiText("sweep-summary");
    return text && text !== before ? text : null;
  }, 20_000, 300);
  const report = await daemon("getSweepReport");
  const hasFindings = ["stoppedRuns", "retriedTasks", "blockedTasks", "waitingTasks", "stalePullRequests", "errors"].some((key) => report[key].length > 0);
  const isFileRuleKept = hasFindings ? Boolean(report.reportPath) && existsSync(report.reportPath) : report.reportPath === null;
  check("S1 the Tasks tab shows the sweep panel, Sweep now shows its summary, and a file is written only when there is something to report", before === "not run yet" && isFileRuleKept, `${before} -> ${after} · file=${report.reportPath ?? "none"}`);
  const { first, second, third } = await phaseHoldAndStart();
  await phaseDeleteAndStorage(first, second, third);
  await quitApp();
}

async function removeEarlierHoldCheckTasks() {
  for (let pass = 0; pass < 3; pass++) {
    const leftovers = (await daemon("listTasks")).filter((task) => task.title.startsWith("Hold check"));
    if (leftovers.length === 0) return;
    for (const task of leftovers) await daemon("deleteTask", { taskId: task.id }).catch(() => undefined);
  }
  throw new Error("Earlier hold-check tasks could not be removed");
}

async function phaseHoldAndStart() {
  await removeEarlierHoldCheckTasks();
  const project = (await daemon("listProjects"))[0];
  const base = { homeProjectId: project.id, description: "e2e hold check", goal: null, mode: { kind: "auto" }, priority: "P3", risk: "low", targetBranch: null, hold: true };
  const first = await daemon("createTask", { ...base, title: "Hold check A", dependsOn: [] });
  const second = await daemon("createTask", { ...base, title: "Hold check B", dependsOn: [first.id] });
  const third = await daemon("createTask", { ...base, title: "Hold check C", dependsOn: [second.id] });
  const stageOf = async (taskId) => (await daemon("listTasks")).find((task) => task.id === taskId)?.stage;
  const stages = async () => `A=${await stageOf(first.id)} B=${await stageOf(second.id)} C=${await stageOf(third.id)}`;
  const onHoldCards = await waitUntil("on-hold cards", async () => {
    const count = await cdp.evaluate(`[...document.querySelectorAll('[data-testid="task-item"][data-stage="on-hold"]')].filter((card) => card.textContent.includes("Hold check")).length`);
    return count === 3 ? count : null;
  }, 10_000, 300);
  check("H1 tasks created with hold land On hold and show in the On hold column", [first, second, third].every((task) => task.stage === "on-hold") && onHoldCards === 3, `${onHoldCards} hold-check cards on hold`);

  await uiStubConfirm([false]);
  const firstDrop = await uiDrag("Hold check C", "queued");
  await sleep(1000);
  const declined = (await uiRecordedConfirms())[0] ?? "";
  check("H2 dragging C to Backlog asks to start A, B and C together, and cancelling moves nothing", firstDrop === "dropped" && ["Hold check A", "Hold check B", "Hold check C"].every((title) => declined.includes(title)) && (await stages()) === "A=on-hold B=on-hold C=on-hold", `${await stages()} · asked: ${declined.replaceAll("\n", " / ")}`);

  const partialStart = await daemon("startTasks", { taskIds: [third.id] }).then(() => "started", (error) => error.message);
  check("H3 the daemon refuses to start C without the on-hold task it depends on", partialStart.includes("Hold check B") && (await stageOf(third.id)) === "on-hold", partialStart);

  await uiStubConfirm([true]);
  await uiDrag("Hold check C", "queued");
  const startedGroup = await waitUntil("B and C queued", async () => ((await stageOf(second.id)) === "backlog" && (await stageOf(third.id)) === "backlog" && (await stageOf(first.id)) !== "on-hold" ? await stages() : null), 10_000, 300);
  check("H4 confirming starts the whole group: B and C wait in the backlog, A is picked up", Boolean(startedGroup), startedGroup);
  const runOfFirst = await waitUntil("A's run", async () => (await daemon("listRuns")).find((run) => run.taskId === first.id && ["queued", "running"].includes(run.status)) ?? null, 30_000, 300);
  await daemon("stopRun", { runId: runOfFirst.id });
  await waitUntil("A stopped", async () => ((await stageOf(first.id)) === "failed" ? true : null), 30_000, 300);

  const partialHold = await daemon("holdTasks", { taskIds: [second.id] }).then(() => "held", (error) => error.message);
  check("H5 the daemon refuses to hold B while C, queued behind it, stays in the backlog", partialHold.includes("Hold check C") && (await stageOf(second.id)) === "backlog", partialHold);

  await uiStubConfirm([true]);
  await uiDrag("Hold check B", "on-hold");
  const heldGroup = await waitUntil("B and C held", async () => ((await stageOf(second.id)) === "on-hold" && (await stageOf(third.id)) === "on-hold" ? await stages() : null), 10_000, 300);
  const heldQuestion = (await uiRecordedConfirms())[0] ?? "";
  check("H6 dragging B back to On hold takes C with it after one confirmation", Boolean(heldGroup) && heldQuestion.includes("Hold check C"), heldGroup);
  return { first, second, third };
}

async function phaseDeleteAndStorage(first, second, third) {
  const thirdFolder = join(DATA_DIR, "tasks", third.id);
  const hadFolder = existsSync(thirdFolder);
  const countCardsTitled = (title) => cdp.evaluate(`[...document.querySelectorAll('[data-testid="task-item"]')].filter((card) => card.textContent.includes(${JSON.stringify(title)})).length`);
  const cardsBefore = await countCardsTitled("Hold check C");
  await cdp.evaluate(`[...document.querySelectorAll('[data-testid="task-item"]')].find((card) => card.textContent.includes("Hold check C")).click()`);
  await waitUntil("delete button", async () => ((await uiCount("delete-task-button")) > 0 ? true : null), 10_000, 300);
  await uiStubConfirm([true]);
  await uiClick("delete-task-button");
  const deleted = await waitUntil("C deleted", async () => (!(await daemon("listTasks")).some((task) => task.id === third.id) ? true : null), 10_000, 300);
  const cardGone = await waitUntil("C card gone", async () => ((await countCardsTitled("Hold check C")) === cardsBefore - 1 ? true : null), 10_000, 300);
  check("D1 Delete task removes the task, its card and its folder after one confirmation", Boolean(deleted) && Boolean(cardGone) && hadFolder && !existsSync(thirdFolder), `folder before=${hadFolder} after=${existsSync(thirdFolder)}`);

  const refusal = await daemon("deleteTask", { taskId: first.id }).then(() => "deleted", (error) => error.message);
  check("D2 a task that an unfinished task depends on cannot be deleted", refusal.includes("Hold check B") && (await daemon("listTasks")).some((task) => task.id === first.id), refusal);
  await daemon("deleteTask", { taskId: second.id });
  await daemon("deleteTask", { taskId: first.id });

  await uiClick("tab-agents");
  const logBefore = await waitUntil("storage panel", async () => uiText("clear-daemon-log-detail"), 10_000, 300);
  await uiStubConfirm([true]);
  await uiClick("clear-daemon-log");
  const logAfter = await waitUntil("daemon log cleared", async () => {
    const text = await uiText("clear-daemon-log-detail");
    return text === "0 KB" ? text : null;
  }, 10_000, 300);
  check("D3 the Agents tab shows Storage with sizes, and Clear empties the daemon log after a confirmation", logBefore !== "0 KB" && logAfter === "0 KB" && (await uiText("storage-result"))?.startsWith("Removed"), `${logBefore} -> ${logAfter}`);
  await checkRefreshKeepsTheTab();
}

async function checkRefreshKeepsTheTab() {
  const isTasksTabSelected = async () => (await cdp.evaluate(`document.querySelector('[data-testid="tab-tasks"]')?.getAttribute("aria-selected")`)) === "true";
  await uiClick("tab-tasks");
  await uiClick("refresh-button");
  await sleep(800);
  const afterRefresh = await isTasksTabSelected();
  const sweepStillShown = (await uiCount("activity-panel")) === 1;
  await cdp.evaluate("location.reload()");
  await sleep(1500);
  await waitUntil("daemon connected after reload", async () => (await uiText("connection-status")) === "daemon connected", 30_000, 500);
  const afterReload = await isTasksTabSelected();
  check("R2 Refresh reloads data without leaving the Tasks tab, and reloading the window reopens the Tasks tab", afterRefresh && sweepStillShown && afterReload, `after refresh=${afterRefresh} after reload=${afterReload}`);
  await uiClick("tab-agents");
}

async function phaseShutdown() {
  if (await isDaemonListening(PIPE) && latestDaemonPid() === null) {
    await daemon("shutdown");
    await waitUntil("daemon stopped before restart", async () => !(await isDaemonListening(PIPE)), 15_000, 300);
  }
  if (!(await isDaemonListening(PIPE))) await startDaemonDetached();
  const daemonPid = latestDaemonPid();
  await daemon("shutdown");
  await waitUntil("daemon stopped", async () => !(await isDaemonListening(PIPE)), 15_000, 300);
  await sleep(500);
  const isProcessGone = powershell(`[bool](Get-Process -Id ${daemonPid} -ErrorAction SilentlyContinue)`) === "False";
  check("shutdown request stops the daemon process and closes the pipe", isProcessGone, `pid ${daemonPid}`);
}

const PHASES = {
  basic: phaseBasic,
  "stop-quit": phaseStopAndQuit,
  restart: phaseRestart,
  isolation: phaseIsolation,
  cleanup: phaseCleanup,
  workspace: phaseWorkspace,
  shutdown: phaseShutdown,
};

const requested = process.argv[2] ?? "all";
const phaseNames = requested === "all" ? Object.keys(PHASES) : [requested];
log(`agent-fleet e2e: phases ${phaseNames.join(", ")}; work dir ${WORK_DIR}; pipe ${PIPE}`);

try {
  for (const name of phaseNames) {
    log(`--- phase ${name}`);
    await PHASES[name]();
  }
} catch (error) {
  check("e2e completed without errors", false, error.stack);
  if (electronProcess?.exitCode === null) electronProcess.kill();
}

log(`SUMMARY: ${results.filter((entry) => entry.passed).length}/${results.length} passed`);
process.exit(results.every((entry) => entry.passed) ? 0 : 1);
