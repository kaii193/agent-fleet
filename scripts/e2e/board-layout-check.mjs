import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const APP_DIR = join(ROOT, "packages", "app");
const BUILT_MAIN = join(APP_DIR, "out", "main", "index.js");
const SOURCE_DIRS = [join(APP_DIR, "src"), join(ROOT, "packages", "shared", "src")];
const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-board-shots-")));
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SHOP = "p-shop";
const API = "p-api";
const FEATURE_ID = "feature-parent";
const RELAYED_ID = "needs-input";
const WIDTHS = [1600, 1100];
const THEMES = ["light", "dark"];
const VIEW_HEIGHT = 1000;
const TALL_HEIGHT = 2000;
const LONG_QUEUE_LENGTH = 15;
const DEFAULT_PRIORITY = "P2";
const COLUMN_TITLES = ["Needs you", "Waiting", "Agents working", "Finished"];
const DONE_ELSEWHERE = "Đã xong ở nơi khác";
const CORRECT_DONE_ELSEWHERE = "Sửa nơi đã xong";
const SHORT_CARD = "Task đã dừng và chờ bạn quyết.";
const LONG_ACTION = `Choose how the export stores customer addresses before the developer goes on. The current rule keeps every address for ten years, the new rule deletes it after thirty days, and both are written in packages/sample-shop/src/exports/customer-addresses/retention-policy/retention-policy-for-exported-customer-addresses.config.ts. Say which rule wins, whether addresses already exported must be deleted too, and who tells the customers whose data is removed.`;

const now = Date.now();
const at = (offsetMs) => new Date(now + offsetMs).toISOString();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];

function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function waitUntil(description, produce, timeoutMs = 20_000, intervalMs = 100) {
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

async function buildWhenOutdated() {
  if (existsSync(BUILT_MAIN) && statSync(BUILT_MAIN).mtimeMs > Math.max(...SOURCE_DIRS.map(newestSourceTime))) return;
  console.log("Building the app…");
  await promisify(execFile)(process.execPath, [join(APP_DIR, "node_modules", "electron-vite", "bin", "electron-vite.js"), "build"], { cwd: APP_DIR });
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function step(role) {
  return { role, agentId: "sample-agent", waitForApproval: false };
}

function sampleTask(id, title, stage, overrides = {}) {
  return {
    id,
    homeProjectId: SHOP,
    title,
    description: "Sample task for the board check",
    stage,
    planRunIds: [],
    planPath: null,
    repoOrder: [],
    devRunIds: [],
    devStepIndex: 0,
    reviewRunId: null,
    reviewPath: null,
    revisionNote: null,
    failureReason: null,
    createdAt: at(-HOUR_MS),
    updatedAt: at(0),
    ...overrides,
  };
}

function queuedRun(id, taskId, role) {
  return {
    id,
    projectId: SHOP,
    prompt: "Sample run",
    worktreeName: id,
    status: "queued",
    createdAt: at(-MINUTE_MS),
    startedAt: null,
    finishedAt: null,
    sessionId: null,
    worktreePath: null,
    baseCommit: null,
    totalCostUsd: null,
    permissionDenialCount: 0,
    failureReason: null,
    taskId,
    role,
  };
}

function landing(number, state, autoMerge = false) {
  return { projectId: SHOP, branch: `feat/sample-${number}`, prUrl: `https://example.invalid/sample-shop/pull/${number}`, autoMerge, state, note: null };
}

const FLEET_CLOSURE = { kind: "pull-request-merged", closedBy: "agent-fleet", reference: { kind: "pull-request", url: "https://example.invalid/sample-shop/pull/14" }, at: at(-MINUTE_MS) };
const workSteps = [step("plan"), step("dev"), step("review")];
const SAMPLES = [
  { group: "decide", task: sampleTask(RELAYED_ID, "Show delivery dates on the order page", "needs-input", { readinessNote: "Which time zone should the delivery date use?", priority: "P3" }) },
  { group: "decide", task: sampleTask("approve-plan", "Move the price rules into one place", "awaiting-approval", { steps: workSteps, stepIndex: 0, priority: "P0", isChecked: true }) },
  { group: "decide", task: sampleTask("approve-review", "Speed up the product search", "awaiting-approval", { steps: workSteps, stepIndex: 2, priority: "P2", isChecked: true }) },
  { group: "decide", task: sampleTask("failed-needs-person", "Export customer addresses", "failed", { steps: workSteps, stepIndex: 1, priority: "P1", needsPerson: LONG_ACTION, failureReason: "spec: Two rules disagree", failureKind: "spec" }) },
  { group: "decide", task: sampleTask("failed-stopped-by-person", "Rename the cart button", "failed", { steps: workSteps, stepIndex: 1, isStoppedByPerson: true, failureReason: "Stopped by you" }) },
  { group: "decide", task: sampleTask("failed-no-steps", "Clean up the old banners", "failed", { failureReason: "environment: The repository could not be read" }) },
  { group: "rescue-gave-up", task: sampleTask("failed-rescue-gave-up", "Merge duplicate customers", "failed", { steps: workSteps, stepIndex: 1, failureReason: "code: Two checks still fail", rescueGaveUp: { code: "left", rootCause: "Hai quy tắc gộp khách hàng trái nhau.", why: "Worker đã xem lại và để nguyên task.", needed: "Chọn quy tắc gộp khách hàng.", rescues: 1, at: at(0) } }) },
  { group: "queued", task: sampleTask("backlog", "Print the packing list (SHOP #41)", "backlog", { dependsOn: ["developing"], priority: "P1", isChecked: true }) },
  { group: "queued", task: sampleTask("checking", "Remember the chosen store", "checking", { checkRunId: "run-check", priority: "P3" }), run: "supervise" },
  { group: "on-hold", task: sampleTask("on-hold", "Offer gift wrapping", "on-hold", { homeProjectId: API, isHeld: true, isChecked: true }) },
  { group: "planning", task: sampleTask("planning", "Split large orders", "planning", { steps: workSteps, planRunIds: ["run-plan"], isChecked: true }), run: "plan" },
  { group: "developing", task: sampleTask("developing", "Support SampleShopInternationalAddressValidationProviderFactory (SHOP #40)", "developing", { steps: workSteps, stepIndex: 1, devRunIds: ["run-dev"], parentId: FEATURE_ID, isChecked: true }), run: "dev" },
  { group: "checking", task: sampleTask("reviewing-gates", "Count returned items", "reviewing", { steps: workSteps, stepIndex: 2, reviewRunId: "run-gates", isChecking: true, isChecked: true }), run: "review" },
  { group: "reviewing", task: sampleTask("reviewing", "Show stock per store", "reviewing", { steps: workSteps, stepIndex: 2, reviewRunId: "run-review", isChecked: true }), run: "review" },
  { group: "waiting-merge", task: sampleTask("landing", "Sort orders by date", "landing", { steps: workSteps, stepIndex: 2, landings: [landing(11, "open", true)], isChecked: true }) },
  { group: "retrying", task: sampleTask("failed-retryable", "Send the receipt again", "failed", { steps: workSteps, stepIndex: 1, isRetryable: true, nextAttemptAt: at(HOUR_MS), failureKind: "environment", failureReason: "environment: The mail service did not answer" }) },
  { group: "retrying", task: sampleTask("failed-waiting-rescue", "Round the tax to cents", "failed", { steps: workSteps, stepIndex: 1, failureReason: "code: Two checks still fail" }) },
  { group: "waiting-merge", task: sampleTask("done-open-pr", "Add a wish list", "done", { steps: workSteps, stepIndex: 2, landings: [landing(12, "open")] }) },
  { group: "setup", task: sampleTask("done-setup", "Show the store map", "done", { homeProjectId: API, landings: [{ ...landing(15, "open"), projectId: API, pullRequest: { setupTodos: ["[before-merge] Add MAP_API_KEY to the test server"], isDraft: false, mergeable: "MERGEABLE", checks: "passing", failingChecks: [], checkedAt: at(0) } }] }) },
  { group: "pull-request", task: sampleTask("done-outside-worker", "Change the order button", "done", { homeProjectId: API, landings: [{ ...landing(16, "open"), projectId: API }] }) },
  { group: "done", task: sampleTask("done-merged", "Fix the empty cart message", "done", { steps: workSteps, stepIndex: 2, landings: [landing(13, "merged")] }) },
  { group: "rejected", task: sampleTask("rejected", "Add a second logo", "rejected", { failureReason: "Not needed any more" }) },
  { group: "not-needed", task: sampleTask("not-needed", "Resolve the conflicts of the gift card page", "not-needed", { closure: FLEET_CLOSURE, failureReason: "Không cần làm nữa: pull request đã merge" }) },
  { group: "archived", task: sampleTask("archived-by-hand", "Remove the test page", "done", { archivedAt: at(-MINUTE_MS) }) },
  { group: "archived", task: sampleTask("archived-by-age", "Update the opening hours", "done", { createdAt: at(-9 * DAY_MS), updatedAt: at(-8 * DAY_MS) }) },
];
const COLUMN_OF_GROUP = {
  decide: "needs-you",
  "rescue-gave-up": "needs-you",
  setup: "needs-you",
  "pull-request": "needs-you",
  queued: "waiting",
  "on-hold": "waiting",
  "waiting-fix": "waiting",
  planning: "working",
  developing: "working",
  checking: "working",
  reviewing: "working",
  retrying: "working",
  "waiting-merge": "finished",
  done: "finished",
  rejected: "finished",
  "not-needed": "finished",
  archived: "finished",
};
const PR_REVIEWER = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const COLLAPSED_GROUPS = { rejected: "Rejected", "not-needed": "No longer needed", archived: "Archived" };
const RUN_IDS = { supervise: "checkRunId", plan: "planRunIds", dev: "devRunIds", review: "reviewRunId" };

function runOf({ task, run }) {
  return queuedRun([task[RUN_IDS[run]]].flat()[0], task.id, run);
}

function fullState() {
  const parent = sampleTask(FEATURE_ID, "International orders", "failed", { steps: workSteps, stepIndex: 1, integrationBranch: "feat/international-orders", dependsOn: ["developing"], isRetryable: true, nextAttemptAt: at(HOUR_MS), failureReason: "code: The whole branch does not pass yet" });
  return { tasks: [...SAMPLES.map(({ task }) => task), parent], runs: SAMPLES.filter(({ run }) => run).map(runOf) };
}

function isolatedEnvironment(dataDir, pipe) {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_") && name !== "ELECTRON_RUN_AS_NODE" && name !== "ELECTRON_RENDERER_URL");
  return {
    ...Object.fromEntries(inherited),
    AGENT_FLEET_DATA_DIR: dataDir,
    AGENT_FLEET_PIPE: pipe,
    AGENT_FLEET_SKILLS_DIR: join(dataDir, "skills"),
    AGENT_FLEET_CLAUDE: "agent-fleet-no-such-claude",
    AGENT_FLEET_GH: "agent-fleet-no-such-gh",
    AGENT_FLEET_UPDATE_TEST_API: "http://127.0.0.1:9/releases",
    AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
    AGENT_FLEET_SWEEP_MINUTES: "0",
    AGENT_FLEET_PR_REVIEW_MINUTES: "0",
  };
}

function showAsNeedsInput(line) {
  const message = JSON.parse(line);
  const relayed = [message.task, ...(Array.isArray(message.result) ? message.result : [])].filter((entry) => entry?.id === RELAYED_ID && "stage" in entry);
  for (const task of relayed) task.stage = "needs-input";
  return relayed.length > 0 ? JSON.stringify(message) : line;
}

function startRelay(relayPipe, daemonPipe) {
  const sockets = new Set();
  const server = createServer((client) => {
    const upstream = connect(daemonPipe);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    createInterface({ input: upstream }).on("line", (line) => client.write(`${showAsNeedsInput(line)}\n`));
  });
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(relayPipe, () => done(stop));
  });
}

async function openPage(port) {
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
  const selector = (testId) => JSON.stringify(`[data-testid="${testId}"]`);
  const page = {
    send,
    evaluate,
    events,
    close: () => socket.close(),
    exists: (testId) => evaluate(`Boolean(document.querySelector(${selector(testId)}))`),
    text: (testId) => evaluate(`document.querySelector(${selector(testId)})?.textContent ?? null`),
    click: (testId) => evaluate(`document.querySelector(${selector(testId)}).click()`),
    choose: (testId, value) =>
      evaluate(`(() => {
        const field = document.querySelector(${selector(testId)});
        const prototype = field.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value").set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      })()`),
    centerOf: (css) =>
      evaluate(`(async () => {
        const element = document.querySelector(${JSON.stringify(css)});
        element.scrollIntoView({ block: "nearest" });
        const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
        await nextFrame();
        await nextFrame();
        const box = element.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 40) };
      })()`),
    resize: async (width, height, theme) => {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
    },
    shoot: async (name, css) => {
      const clip = css && (await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 }; })()`));
      const { data } = await send("Page.captureScreenshot", clip ? { format: "png", clip } : { format: "png" });
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
    },
  };
  await send("Page.enable");
  return page;
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      done(true);
    });
  });
}

async function withBoard(name, { tasks, runs = [] }, { throughRelay = false, gh = "agent-fleet-no-such-gh", prepare = () => undefined, beforeApp = async () => undefined }, use) {
  const work = mkdtempSync(join(tmpdir(), `agent-fleet-board-${name}-`));
  const dataDir = join(work, "data");
  const daemonPipe = `\\\\.\\pipe\\agent-fleet-board-${name}-${process.pid}`;
  const appPipe = throughRelay ? `${daemonPipe}-relay` : daemonPipe;
  const projects = [
    { id: SHOP, name: "sample-shop", repoPath: join(work, "sample-shop") },
    { id: API, name: "sample-api", repoPath: join(work, "sample-api") },
  ];
  for (const directory of [dataDir, ...projects.map((project) => project.repoPath)]) mkdirSync(directory, { recursive: true });
  prepare(work, projects);
  writeFileSync(join(dataDir, "state.json"), JSON.stringify({ projects, runs, tasks, workerSettings: [PR_REVIEWER], pausedUntil: at(HOUR_MS) }));
  const daemon = (method, params = {}) => requestDaemon(daemonPipe, method, params);
  let daemonProcess = null;
  let app = null;
  let page = null;
  let stopRelay = null;
  try {
    daemonProcess = spawn(process.execPath, [join(ROOT, "packages", "daemon", "src", "main.ts")], { env: { ...isolatedEnvironment(dataDir, daemonPipe), AGENT_FLEET_GH: gh }, stdio: "ignore" });
    await waitUntil(`the ${name} daemon`, () => isDaemonListening(daemonPipe));
    await beforeApp(daemon);
    if (throughRelay) stopRelay = await startRelay(appPipe, daemonPipe);
    const port = await freePort();
    const electron = createRequire(join(APP_DIR, "package.json"))("electron");
    app = spawn(electron, [APP_DIR, `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, "user-data")}`, "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"], { env: isolatedEnvironment(dataDir, appPipe), stdio: "ignore" });
    page = await openPage(port);
    await waitUntil("daemon connected", async () => (await page.text("connection-status")) === "daemon connected", 30_000);
    await page.resize(1600, VIEW_HEIGHT, "light");
    await page.click("tab-tasks");
    await use(page, daemon);
  } finally {
    page?.close();
    if (app) {
      app.kill();
      await waitForExit(app, 10_000);
    }
    stopRelay?.();
    if (daemonProcess) {
      await daemon("shutdown").catch(() => undefined);
      if (!(await waitForExit(daemonProcess, 10_000))) daemonProcess.kill();
    }
    await sleep(500);
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      console.log(`Could not delete ${work}: ${error.message}`);
    }
  }
}

function readBoard(page) {
  return page.evaluate(`(() => {
    const cards = [...document.querySelectorAll('[data-testid="task-item"]')].map((card) => ({
      id: card.dataset.taskId,
      stage: card.dataset.stage,
      group: card.closest('[data-testid^="task-group-"]').dataset.testid.replace("task-group-", ""),
      column: card.closest('[data-testid^="task-column-"]').dataset.testid.replace("task-column-", ""),
      priority: card.querySelector('[data-testid="task-priority"]')?.textContent ?? null,
      text: card.textContent,
      line: card.querySelector('[data-testid="task-status-line"]').textContent,
    }));
    const groups = [...document.querySelectorAll("section[data-testid^='task-group-']")].map((group) => ({ key: group.dataset.testid.replace("task-group-", ""), head: group.firstElementChild.textContent }));
    return { cards, groups, columns: [...document.querySelectorAll('[data-testid^="task-column-"] h2')].map((title) => title.textContent) };
  })()`);
}

function measureOverflow(page) {
  return page.evaluate(`(() => {
    const tooWide = (element) => element.scrollWidth > element.clientWidth;
    const problems = [];
    if (tooWide(document.documentElement)) problems.push("page");
    if (tooWide(document.querySelector(".body"))) problems.push("body");
    for (const column of document.querySelectorAll('[data-testid^="task-column-"]')) {
      if (tooWide(column) || tooWide(column.querySelector(".task-column-body"))) problems.push(column.dataset.testid);
      for (const title of column.querySelectorAll("h2, h3")) if (tooWide(title)) problems.push("title " + title.textContent);
    }
    for (const card of document.querySelectorAll('[data-testid="task-item"]')) {
      const right = card.getBoundingClientRect().right;
      const escapes = [...card.querySelectorAll("*")].some((part) => part.getBoundingClientRect().right > right);
      if (tooWide(card) || escapes) problems.push("card " + card.dataset.taskId);
    }
    const line = document.querySelector('[data-testid="activity-toggle"]');
    if (tooWide(line) || line.getBoundingClientRect().height > 48) problems.push("activity line");
    return { problems, cards: document.querySelectorAll('[data-testid="task-item"]').length, page: document.documentElement.scrollWidth + "/" + document.documentElement.clientWidth };
  })()`);
}

async function checkGroups(page) {
  const collapsed = await readBoard(page);
  check("1 the columns read Needs you, Waiting, Agents working, Finished", collapsed.columns.join() === COLUMN_TITLES.join(), collapsed.columns.join(" | "));
  const hidden = collapsed.cards.filter((card) => card.group in COLLAPSED_GROUPS);
  for (const [key, title] of Object.entries(COLLAPSED_GROUPS)) {
    const count = SAMPLES.filter((sample) => sample.group === key).length;
    const head = collapsed.groups.find((group) => group.key === key)?.head ?? "missing";
    check(`2 "${key}" starts collapsed, with its name and count`, hidden.length === 0 && head.includes(title) && head.endsWith(String(count)), `${head}, cards shown: ${hidden.length}`);
    await page.click(`task-group-toggle-${key}`);
  }
  const { cards } = await readBoard(page);
  for (const key of Object.keys(COLLAPSED_GROUPS)) {
    const expected = SAMPLES.filter((sample) => sample.group === key).length;
    const shown = cards.filter((card) => card.group === key).length;
    check(`2 a click on "${key}" shows its cards`, shown === expected, `${shown} of ${expected}`);
  }
  for (const { task, group } of SAMPLES) {
    const own = cards.filter((card) => card.id === task.id);
    const isRight = own.length === 1 && own[0].stage === task.stage && own[0].group === group && own[0].column === COLUMN_OF_GROUP[group];
    check(`1 stage ${task.stage} (${task.id}) has one card, in ${COLUMN_OF_GROUP[group]} / ${group}`, isRight, own.map((card) => `${card.column} / ${card.group}${task.id === RELAYED_ID ? ", stage shown through the relay pipe" : ""}`).join(" and ") || "no card");
  }
  const closedByFleet = cards.find((card) => card.id === "not-needed");
  check("9 a task Agent Fleet closed says so, and not that a person rejected it", closedByFleet?.line.includes("Closed by Agent Fleet") && !/rejected/i.test(closedByFleet.text), closedByFleet?.line);
  const strip = await page.text("feature-strip");
  check("1 the parent task stays in the feature strip and has no card", strip?.includes("International orders") && !cards.some((card) => card.id === FEATURE_ID) && cards.length === SAMPLES.length, `${cards.length} cards for ${SAMPLES.length} tasks`);
}

async function checkCards(page) {
  const { cards } = await readBoard(page);
  const action = await page.evaluate(`(() => {
    const line = document.querySelector('[data-task-id="failed-needs-person"] [data-testid="task-status-line"]');
    return { text: line.textContent, scroll: line.scrollHeight, client: line.clientHeight || line.scrollHeight, clamp: getComputedStyle(line).webkitLineClamp, overflow: getComputedStyle(line).overflow };
  })()`);
  check("3 a Needs you card with a long action stays short and is not cut", action.text.includes(SHORT_CARD) && !action.text.includes(LONG_ACTION) && action.scroll <= action.client && action.clamp === "none" && action.overflow === "visible", `${action.text}, height ${action.scroll}/${action.client}, line clamp ${action.clamp}`);
  await page.evaluate(`document.querySelector('[data-task-id="failed-needs-person"]').click()`);
  await waitUntil("the task detail", () => page.exists("needs-person"));
  const inFull = await page.text("needs-person");
  check("3 the task page shows the long action in full", inFull.includes(LONG_ACTION), `${inFull.length} characters`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));
  for (const priority of ["P0", "P1", "P2", "P3"]) {
    const own = cards.filter((card) => (SAMPLES.find(({ task }) => task.id === card.id).task.priority ?? DEFAULT_PRIORITY) === priority);
    const shouldShow = priority === "P0" || priority === "P1";
    const isRight = own.length > 0 && own.every((card) => (shouldShow ? card.priority === priority : card.priority === null && !card.text.includes(priority)));
    check(`3 ${priority} cards ${shouldShow ? "show" : "do not show"} their priority`, isRight, `${own.length} card(s)`);
  }
}

async function checkActivity(page, daemon) {
  const closed = { sweep: await page.text("sweep-summary"), paused: await page.text("activity-paused"), error: await page.text("activity-sweep-error"), isOpen: await page.exists("activity-body") };
  const errorWidth = await page.evaluate(`document.querySelector('[data-testid="activity-sweep-error"]').getBoundingClientRect().width`);
  check("4 the closed line shows the sweep error and the usage limit pause", !closed.isOpen && closed.paused?.includes("Claude usage limit") && closed.error?.includes("agent-fleet-no-such-gh") && errorWidth > 100, `${closed.sweep} | ${closed.paused} | ${closed.error}`);
  await page.shoot("activity-closed");
  await page.click("activity-toggle");
  const report = await daemon("getSweepReport");
  const details = await page.text("sweep-details");
  const agents = await page.evaluate(`document.querySelectorAll('[data-testid="active-agent"]').length`);
  const parts = { "sweep-now": await page.exists("sweep-now"), "resume-now": await page.exists("resume-now"), "paused-banner": await page.exists("paused-banner") };
  check("4 the open panel shows every sweep error, the agents, the pause and its buttons", report.errors.length > 0 && report.errors.every((error) => details.includes(error)) && agents === SAMPLES.filter(({ run }) => run).length && Object.values(parts).every(Boolean), `${report.errors.length} errors, ${agents} agents, ${Object.keys(parts).join(", ")}`);
  await page.shoot("activity-open");
  await page.click("sweep-now");
  const next = await waitUntil("a new sweep", async () => {
    const latest = await daemon("getSweepReport");
    return latest.finishedAt !== report.finishedAt && latest;
  });
  check("4 Sweep now runs a sweep", true, `${report.finishedAt} -> ${next.finishedAt}`);
  await page.click("activity-toggle");
}

async function checkSizes(page) {
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      await page.resize(width, VIEW_HEIGHT, theme);
      const { problems, cards, page: widths } = await measureOverflow(page);
      const background = await page.evaluate(`getComputedStyle(document.body).backgroundColor`);
      check(`6 nothing overflows at ${width} pixels, ${theme}`, problems.length === 0 && cards === SAMPLES.length, problems.join(", ") || `page ${widths}, ${cards} cards measured, background ${background}`);
      await page.shoot(`board-${width}-${theme}`);
    }
  }
  await page.resize(1600, TALL_HEIGHT, "light");
  await page.shoot("board-all-groups");
  await page.shoot("needs-you", '[data-testid="task-column-needs-you"]');
  await page.resize(1600, VIEW_HEIGHT, "light");
}

async function openMenu(page, css) {
  const { x, y } = await page.centerOf(css);
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "right", clickCount: 1 });
  await waitUntil("the context menu", () => page.exists("context-menu"));
  return page.text("context-menu");
}

function pickMenuItem(page, label) {
  return page.evaluate(`[...document.querySelectorAll('[data-testid="context-menu"] button')].find((item) => item.textContent === ${JSON.stringify(label)}).click()`);
}

async function readStopped(page) {
  const { cards } = await readBoard(page);
  return { header: parseInt(await page.text("stat-stopped"), 10), cards: cards.filter((card) => card.stage === "failed").length };
}

async function checkInteractions(page, daemon) {
  const stopped = await readStopped(page);
  check("8 the stopped number equals the failed cards", stopped.cards === 6 && stopped.header === stopped.cards, `header ${stopped.header}, cards ${stopped.cards}, plus one failed parent, one rejected and one no longer needed task not counted`);

  const card = '[data-task-id="done-merged"]';
  const menu = await openMenu(page, card);
  await pickMenuItem(page, "Archive");
  const groupOf = async (id) => (await readBoard(page)).cards.find((entry) => entry.id === id)?.group;
  await waitUntil("the archived card", async () => (await groupOf("done-merged")) === "archived");
  const archivedAt = (await daemon("listTasks")).find((task) => task.id === "done-merged").archivedAt;
  await openMenu(page, card);
  await pickMenuItem(page, "Unarchive");
  await waitUntil("the restored card", async () => (await groupOf("done-merged")) === "done");
  check("8 the context menu opens, archives a done task into Archived, and restores it", menu.includes("Archive") && Boolean(archivedAt), `archivedAt ${archivedAt}, then back in done`);

  await page.evaluate(`document.querySelector('[data-task-id="backlog"]').click()`);
  await waitUntil("the task detail", () => page.exists("task-detail"));
  const isSelected = await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="backlog"]').classList.contains("selected")`);
  const meta = await page.text("task-meta");
  check("8 a click selects a card and opens its detail, with what left the card", isSelected && meta.includes("checked") && meta.includes("runs after Support SampleShopInternationalAddressValidationProviderFactory (SHOP #40) is finished"), meta);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));
  await page.evaluate(`document.querySelector('[data-task-id="failed-retryable"]').click()`);
  await waitUntil("the task detail", () => page.exists("task-detail"));
  const failedMeta = await page.text("task-meta");
  check("8 the detail of a failed task shows its kind, retry number and time", failedMeta.includes("failure: environment") && /retry 1 of 3 at \d/.test(failedMeta), failedMeta);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));

  await page.choose("feature-filter", FEATURE_ID);
  await sleep(200);
  const part = await readBoard(page);
  const filteredStopped = await readStopped(page);
  const shownGroups = part.groups.map((group) => group.key);
  check("2 groups without a task are not in the page, and the four columns stay", shownGroups.join() === "developing" && part.columns.length === 4, `groups shown: ${shownGroups.join()}`);
  check("8 the feature filter shows only the feature's part, and the stopped number follows", part.cards.map((entry) => entry.id).join() === "developing" && filteredStopped.header === 0, `cards ${part.cards.map((entry) => entry.id).join()}, stopped ${filteredStopped.header}`);
  await page.choose("feature-filter", "all");
  await page.choose("time-filter", "today");
  await sleep(200);
  const today = await readBoard(page);
  check("8 the time filter hides the task last active eight days ago", today.cards.length === SAMPLES.length - 1 && !today.cards.some((entry) => entry.id === "archived-by-age"), `${today.cards.length} cards`);
  await page.choose("time-filter", "all");
  await sleep(200);

  await page.click("task-layout-list");
  await waitUntil("the list", () => page.exists("task-list"));
  const rows = () => page.evaluate(`[...document.querySelectorAll('[data-testid="task-list-row"]')].map((row) => row.dataset.taskId)`);
  const allRows = await rows();
  const options = await page.evaluate(`[...document.querySelectorAll('[data-testid="task-list-group"] option')].map((option) => option.textContent)`);
  const wrongGroups = [];
  for (const group of Object.keys(COLUMN_OF_GROUP)) {
    await page.choose("task-list-group", group);
    await sleep(100);
    const expected = SAMPLES.filter((sample) => sample.group === group).map((sample) => sample.task.id);
    if (group === "retrying") expected.push(FEATURE_ID);
    if ((await rows()).sort().join() !== expected.sort().join()) wrongGroups.push(group);
  }
  check("8 List shows every task and filters by the board's groups, Archived included", allRows.length === SAMPLES.length + 1 && wrongGroups.length === 0, `${allRows.length} rows; ${options.join(", ")}${wrongGroups.length > 0 ? `; wrong: ${wrongGroups.join()}` : ""}`);
  await page.choose("task-list-group", "all");
  await page.choose("task-list-search", "wish list");
  await sleep(200);
  const found = await rows();
  await page.evaluate(`document.querySelector('[data-testid="task-list-select"]').click()`);
  await sleep(100);
  const deleteLabel = await page.text("task-list-delete");
  check("8 List still searches and selects", found.join() === "done-open-pr" && deleteLabel === "Delete selected (1)", `${found.join()}; ${deleteLabel}`);
  await page.shoot("list");
  await page.click("task-layout-board");
  await waitUntil("the board", () => page.exists("task-column-needs-you"));
}

async function checkRescuerOff(page, daemon) {
  const { workers } = await daemon("getDaemonInfo");
  const { id, mode, projectIds, intervalMinutes, agentId, maxParallelReviews } = workers.find((worker) => worker.id === "task-rescuer");
  await daemon("saveWorkerSettings", { id, isEnabled: false, mode, projectIds, intervalMinutes, agentId, maxParallelReviews });
  await page.click("refresh-button");
  const groupOf = async (taskId) => (await readBoard(page)).cards.find((entry) => entry.id === taskId)?.group;
  await waitUntil("the task to move to Needs you", async () => (await groupOf("failed-waiting-rescue")) === "decide");
  check("1 with the rescue worker off, a failed task needs you while a retryable one still retries by itself", (await groupOf("failed-retryable")) === "retrying", `failed-waiting-rescue in ${await groupOf("failed-waiting-rescue")}, failed-retryable in ${await groupOf("failed-retryable")}`);
}

async function checkResume(page, daemon) {
  await page.click("activity-toggle");
  await page.click("resume-now");
  await waitUntil("the pause to end", async () => !(await page.exists("activity-paused")));
  const { pausedUntil } = await daemon("getDaemonInfo");
  check("4 the resume button ends the usage limit pause", pausedUntil === null, `pausedUntil ${pausedUntil}`);
}

async function runFull() {
  const options = { throughRelay: true, beforeApp: (daemon) => daemon("runSweep") };
  await withBoard("full", fullState(), options, async (page, daemon) => {
    await waitUntil("the sample cards", () => page.exists("task-item"));
    await waitUntil("the sweep error", () => page.exists("activity-sweep-error"));
    await checkGroups(page);
    await checkCards(page);
    await checkActivity(page, daemon);
    await checkSizes(page);
    await checkInteractions(page, daemon);
    await checkRescuerOff(page, daemon);
    await checkResume(page, daemon);
  });
}

async function dragCard(page, daemon, { taskId, target, title, stage, shot = `dragging-to-${target}` }) {
  const targetId = `task-group-${target}`;
  const wasShown = await page.exists(targetId);
  const from = await page.centerOf(`[data-task-id="${taskId}"]`);
  const eventsBefore = page.events.length;
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", buttons: 1, clickCount: 1 });
  for (const offset of [4, 8, 16]) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + offset, y: from.y + offset, button: "left", buttons: 1 });
  const { data } = (await waitUntil("the drag to start", () => page.events.slice(eventsBefore).find((event) => event.method === "Input.dragIntercepted"))).params;
  await waitUntil(`the group ${target} to appear`, () => page.exists(targetId));
  const isHighlighted = await page.evaluate(`document.querySelector('[data-testid="${targetId}"]').classList.contains("drop-target")`);
  const isInView = await page.evaluate(`(() => {
    const box = document.querySelector('[data-testid="${targetId}"]').getBoundingClientRect();
    const body = document.querySelector('[data-testid="task-column-waiting"] .task-column-body').getBoundingClientRect();
    return box.top >= body.top - 1 && box.bottom <= body.bottom + 1 && box.bottom <= innerHeight;
  })()`);
  const to = await page.centerOf(`[data-testid="${targetId}"]`);
  for (const type of ["dragEnter", "dragOver"]) await page.send("Input.dispatchDragEvent", { type, ...to, data });
  const text = await page.text(targetId);
  await page.shoot(shot);
  await page.send("Input.dispatchDragEvent", { type: "drop", ...to, data });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 });
  const stageNow = async () => (await daemon("listTasks")).find((task) => task.id === taskId).stage;
  const reached = await waitUntil(`the daemon to say ${stage}`, async () => (await stageNow()) === stage, 10_000).then(
    () => stage,
    () => stageNow(),
  );
  check(`5 dragging to an empty ${title} reveals and highlights it in view`, !wasShown && isHighlighted && isInView && text.includes("Drop here"), `shown before ${wasShown}, highlighted ${isHighlighted}, in view ${isInView}, text "${text}"`);
  check(`5 dropping on ${title} changes the task`, reached === stage, `the daemon says ${reached}`);
  await waitUntil("the card in its new group", () => page.evaluate(`Boolean(document.querySelector('[data-testid="${targetId}"] [data-task-id="${taskId}"]'))`));
  const isStillHighlighted = await page.evaluate(`Boolean(document.querySelector(".drop-target"))`);
  check(`5 the highlight on ${title} ends with the drop`, !isStillHighlighted);
}

async function runDrag() {
  const task = sampleTask("dragged", "Offer gift wrapping", "on-hold", { isHeld: true, isChecked: true });
  await withBoard("drag", { tasks: [task] }, {}, async (page, daemon) => {
    await waitUntil("the card", () => page.exists("task-item"));
    await page.send("Input.setInterceptDrags", { enabled: true });
    await dragCard(page, daemon, { taskId: task.id, target: "queued", title: "Queued", stage: "backlog" });
    await dragCard(page, daemon, { taskId: task.id, target: "on-hold", title: "On hold", stage: "on-hold" });
  });
}

async function runLongQueue() {
  const tasks = Array.from({ length: LONG_QUEUE_LENGTH }, (_, index) => sampleTask(`queued-${index}`, `Queued sample ${index + 1}`, "backlog", { isChecked: true, createdAt: at(index * 1000 - HOUR_MS) }));
  await withBoard("long", { tasks }, {}, async (page, daemon) => {
    await waitUntil("the cards", () => page.exists("task-item"));
    await page.send("Input.setInterceptDrags", { enabled: true });
    await dragCard(page, daemon, { taskId: "queued-0", target: "on-hold", title: `On hold below ${LONG_QUEUE_LENGTH} queued cards`, stage: "on-hold", shot: "dragging-long-queue" });
  });
}

function createSampleRepository(work, repoPath) {
  const origin = join(work, "origin.git");
  const git = (...args) => execFileSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", ...args], { cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (name) => {
    writeFileSync(join(repoPath, name), name);
    git("add", name);
    git("commit", "-q", "-m", `feat: ${name}`);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "--bare", "-b", "main", origin);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  const onMain = commit("done");
  git("push", "-q", "origin", "main");
  git("checkout", "-q", "-b", "feat/other");
  const elsewhere = commit("other");
  git("push", "-q", "origin", "feat/other");
  writeFileSync(join(work, "fake-prs.json"), JSON.stringify([{ number: 1, state: "MERGED", base: "main", head: "feat/other", title: "Sample", body: "", autoMerge: false, createdAt: at(-HOUR_MS), checks: [] }]));
  return { onMain, elsewhere };
}

async function submitDoneElsewhere(page, kind, reference, shot) {
  await waitUntil("the form", () => page.exists("done-elsewhere-form"));
  const isDisabledWhenEmpty = await page.evaluate(`document.querySelector('[data-testid="done-elsewhere-submit"]').disabled`);
  await page.choose("done-elsewhere-kind", kind);
  await page.choose("done-elsewhere-input", reference);
  await waitUntil("the form to accept a click", () => page.evaluate(`!document.querySelector('[data-testid="done-elsewhere-submit"]').disabled`));
  await page.shoot(shot);
  await page.click("done-elsewhere-submit");
  return isDisabledWhenEmpty;
}

async function checkMarkedDetail(page, daemon, taskId, reference, shot) {
  await waitUntil("the closed form", async () => !(await page.exists("done-elsewhere-form")));
  const closure = await waitUntil("what the detail says about the closure", () => page.text("task-closure"));
  const { stage, closure: saved } = (await daemon("listTasks")).find((task) => task.id === taskId);
  const failureShown = await page.evaluate(`Boolean(document.querySelector('[data-testid="task-detail"] .failure, [data-testid="failure-summary"]'))`);
  check(`9 the detail of ${taskId} says a person in the app closed it, and where it was done`, stage === "not-needed" && saved.closedBy === "app-user" && closure.includes("a person in the app") && closure.includes(reference) && !failureShown, closure);
  await page.shoot(shot);
}

async function runDoneElsewhere() {
  let commits = null;
  const tasks = [
    sampleTask("rejected-by-person", "Add a second logo", "rejected"),
    sampleTask("held", "Offer gift wrapping", "on-hold", { isHeld: true, isChecked: true }),
    sampleTask("closed-by-fleet", "Resolve the conflicts of the gift card page", "on-hold", { isHeld: true, isChecked: true, fixesPullRequest: { url: "https://fake.invalid/pr/1", branch: "feat/other" } }),
    sampleTask("stopped", "Rename the cart button", "failed", { steps: workSteps, stepIndex: 1, isStoppedByPerson: true, failureReason: "Stopped by you" }),
  ];
  const prepare = (work, projects) => {
    commits = createSampleRepository(work, projects[0].repoPath);
  };
  await withBoard("elsewhere", { tasks }, { gh: join(import.meta.dirname, "fake-gh.mjs"), prepare, beforeApp: (daemon) => daemon("runSweep") }, async (page, daemon) => {
    await waitUntil("the cards", () => page.exists("task-item"));
    const whileCollapsed = await readBoard(page);
    check("9 a task the sweep closed starts hidden in No longer needed", whileCollapsed.groups.some((group) => group.head.includes("No longer needed") && group.head.endsWith("1")) && !whileCollapsed.cards.some((card) => card.id === "closed-by-fleet"), whileCollapsed.groups.map((group) => group.head).join(" | "));
    for (const key of ["rejected", "not-needed"]) await page.click(`task-group-toggle-${key}`);
    await waitUntil("the opened groups", () => page.exists("task-group-not-needed"));
    const { cards } = await readBoard(page);
    const groupOf = (id) => cards.find((card) => card.id === id)?.group;
    const stopped = await readStopped(page);
    check("9 with both groups open, only the stopped task is counted as stopped", groupOf("rejected-by-person") === "rejected" && groupOf("closed-by-fleet") === "not-needed" && stopped.header === 1, `stopped ${stopped.header}`);
    await page.shoot("not-needed-group");

    const fleetMenu = await openMenu(page, '[data-task-id="closed-by-fleet"]');
    check("9 a task Agent Fleet closed cannot be marked again", !fleetMenu.includes(DONE_ELSEWHERE) && !fleetMenu.includes(CORRECT_DONE_ELSEWHERE), fleetMenu);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitUntil("the menu to close", async () => !(await page.exists("context-menu")));

    await openMenu(page, '[data-task-id="rejected-by-person"]');
    await pickMenuItem(page, DONE_ELSEWHERE);
    const isDisabledWhenEmpty = await submitDoneElsewhere(page, "commit", commits.elsewhere, "done-elsewhere-refused-form");
    const refusal = await waitUntil("the refusal", () => page.text("done-elsewhere-error"));
    const stageAfterRefusal = (await daemon("listTasks")).find((task) => task.id === "rejected-by-person").stage;
    check("9 a commit that is not on the branch is refused in the form, which stays open", isDisabledWhenEmpty && refusal.includes("is not on the branch main") && stageAfterRefusal === "rejected" && (await page.exists("done-elsewhere-form")), `${refusal}; the task is ${stageAfterRefusal}`);
    await page.shoot("done-elsewhere-refusal");
    await submitDoneElsewhere(page, "commit", commits.onMain.slice(0, 10), "done-elsewhere-form-commit");
    await checkMarkedDetail(page, daemon, "rejected-by-person", commits.onMain, "done-elsewhere-detail-commit");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));

    await page.evaluate(`document.querySelector('[data-task-id="held"]').click()`);
    await waitUntil("the task detail", () => page.exists("done-elsewhere-button"));
    await page.click("done-elsewhere-button");
    await waitUntil("the form", () => page.exists("done-elsewhere-form"));
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitUntil("the form to close", async () => !(await page.exists("done-elsewhere-form")));
    check("9 Escape closes the form and keeps the detail open", await page.exists("task-detail"));
    await page.click("done-elsewhere-button");
    const url = "https://fake.invalid/pr/1";
    await submitDoneElsewhere(page, "pull-request", url, "done-elsewhere-form-pull-request");
    await checkMarkedDetail(page, daemon, "held", url, "done-elsewhere-detail-pull-request");

    const label = await page.text("done-elsewhere-button");
    await page.click("done-elsewhere-button");
    await submitDoneElsewhere(page, "commit", commits.onMain.slice(0, 10), "done-elsewhere-correction-form");
    await checkMarkedDetail(page, daemon, "held", commits.onMain, "done-elsewhere-detail-corrected");
    check("9 a task done elsewhere offers to correct where, and the detail shows the new place", label === CORRECT_DONE_ELSEWHERE && !(await page.text("task-closure")).includes(url), `${label}; ${await page.text("task-closure")}`);
  });
}

async function runEmpty() {
  await withBoard("empty", { tasks: [] }, {}, async (page) => {
    await waitUntil("the empty text", () => page.evaluate(`document.querySelector(".empty")?.textContent.startsWith("No tasks yet") ?? false`));
    const text = await page.evaluate(`document.querySelector(".empty").textContent`);
    const { columns } = await readBoard(page);
    check("7 with no task the guide shows and there is no column", text.includes("New task") && columns.length === 0, text);
    await page.shoot("empty");
  });
}

mkdirSync(SHOTS, { recursive: true });
await buildWhenOutdated();
createRequire(join(APP_DIR, "package.json"))("electron");
const outcomes = await Promise.allSettled([runFull(), runDrag(), runLongQueue(), runDoneElsewhere(), runEmpty()]);
for (const outcome of outcomes) if (outcome.status === "rejected") check("every scenario runs to its end", false, outcome.reason.stack);
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
