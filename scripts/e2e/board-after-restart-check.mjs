import { mkdtempSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { buildAppWhenOutdated, sleep, waitUntil } from "../lib/app-harness.mjs";
import { isDaemonListening } from "../lib/daemon-client.mjs";
import { createTask, withUpdatableApp } from "../lib/update-fixture.mjs";

const [timesArgument = "10", shotsArgument] = process.argv.slice(2);
const TIMES = Number(timesArgument);
const SHOTS_DIR = resolve(shotsArgument ?? mkdtempSync(join(tmpdir(), "agent-fleet-board-shots-")));
const VERSION = "1.0.0";
const UNREACHABLE_RELEASES = "http://127.0.0.1:9/releases";
const TITLES = ["Third", "Fourth"];
const HELD_METHODS = new Set(["listTasks", "listRuns"]);
const HOLD_MS = 1_500;
const DAEMON_OFF_MS = 1_500;
const WATCH_MS = 3_000;
const START_TIMEOUT_MS = 40_000;
const UPSTREAM_RETRY_MS = 50;
const WORKING_LINE = "Writing the code";
const WORKING_COLUMN = "task-column-working";
const REOPENINGS_PER_RUN = 3;

let passed = 0;
let total = 0;

function check(name, isPassed, detail) {
  total += 1;
  if (isPassed) passed += 1;
  console.log(`${isPassed ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

async function connectWhenReady(pipe) {
  while (true) {
    const socket = await new Promise((done) => {
      const candidate = connect(pipe);
      candidate.once("connect", () => done(candidate));
      candidate.once("error", () => done(null));
    });
    if (socket) return socket;
    await sleep(UPSTREAM_RETRY_MS);
  }
}

function startLateAnswerRelay(relayPipe, daemonPipe) {
  const sockets = new Set();
  const seen = { askedForTasks: false, answeredStages: {}, notifiedWhileHeld: new Set(), isHolding: false };
  const readLine = (client, methods, line) => {
    const message = JSON.parse(line);
    if (message.notification === "task-updated" && seen.isHolding) seen.notifiedWhileHeld.add(`${message.task.title}=${message.task.stage}`);
    const method = methods.get(message.id);
    if (!HELD_METHODS.has(method)) {
      client.write(`${line}\n`);
      return;
    }
    if (method === "listTasks") {
      seen.isHolding = true;
      seen.answeredStages = Object.fromEntries(message.result.map((task) => [task.title, task.stage]));
    }
    setTimeout(() => {
      seen.isHolding = false;
      client.write(`${line}\n`);
    }, HOLD_MS);
  };
  const serve = async (client) => {
    const methods = new Map();
    const waiting = [];
    let upstream = null;
    sockets.add(client);
    client.on("error", () => client.destroy());
    client.on("close", () => upstream?.destroy());
    createInterface({ input: client }).on("line", (line) => {
      const { id, method } = JSON.parse(line);
      methods.set(id, method);
      if (method === "listTasks") seen.askedForTasks = true;
      if (upstream) upstream.write(`${line}\n`);
      else waiting.push(line);
    });
    upstream = await connectWhenReady(daemonPipe);
    sockets.add(upstream);
    upstream.on("error", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    createInterface({ input: upstream }).on("line", (line) => readLine(client, methods, line));
    for (const line of waiting) upstream.write(`${line}\n`);
  };
  const server = createServer((client) => void serve(client));
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(relayPipe, () => done({ seen, stop }));
  });
}

function readBoard(page) {
  return page.evaluate(`(() => {
    const textOf = (selector, root = document) => root.querySelector(selector)?.textContent.replace(/\\s+/g, " ").trim() ?? "";
    const titleOf = (card) => ${JSON.stringify(TITLES)}.find((title) => card.textContent.includes(title));
    const cards = [...document.querySelectorAll('[data-testid="task-item"]')];
    return {
      tasks: Object.fromEntries(cards.map((card) => [titleOf(card), textOf('[data-testid="task-status-line"]', card)])),
      columns: Object.fromEntries(cards.map((card) => [titleOf(card), card.closest('[data-testid^="task-column-"]').dataset.testid])),
      waitingAgents: cards.filter((card) => card.textContent.includes("(waiting)")).map(titleOf),
      running: textOf('[data-testid="stat-running"]'),
    };
  })()`);
}

function isBoardRight(board, stages) {
  const areTasksRight = TITLES.every((title) => stages[title] === "developing" && board.tasks[title] === WORKING_LINE && board.columns[title] === WORKING_COLUMN);
  return areTasksRight && board.waitingAgents.length === 0 && board.running.startsWith(String(TITLES.length));
}

async function compareBoard(app, page) {
  await page.click("tab-tasks");
  await waitUntil("the task cards", () => page.exists("task-item"));
  const from = Date.now();
  let rightAfterMs = null;
  let board;
  let stages;
  while (Date.now() - from < WATCH_MS) {
    stages = Object.fromEntries((await app.daemon("listTasks")).map((task) => [task.title, task.stage]));
    board = await readBoard(page);
    if (!isBoardRight(board, stages)) rightAfterMs = null;
    else rightAfterMs ??= Date.now() - from;
    await sleep(100);
  }
  const runs = await app.daemon("listRuns");
  const resumes = runs.map((run) => run.resumedAt?.length ?? 0).join("+");
  const detail = `board: ${JSON.stringify(board.tasks)}, in ${JSON.stringify(board.columns)}, "${board.running}"; daemon: ${JSON.stringify(stages)}, resumes ${resumes}`;
  return { isRight: rightAfterMs !== null, detail: rightAfterMs === null ? `still wrong after ${WATCH_MS} ms; ${detail}` : `right ${rightAfterMs} ms after the cards showed; ${detail}` };
}

async function stopEverything(app) {
  await app.daemon("shutdown").catch(() => undefined);
  await app.closeApp();
  await waitUntil("the daemon to stop", async () => !(await isDaemonListening(app.pipe)));
  await sleep(DAEMON_OFF_MS);
}

async function reopenThroughLateAnswers(app, attempt) {
  await stopEverything(app);
  const relayPipe = `${app.pipe}-late-${attempt}`;
  const relay = await startLateAnswerRelay(relayPipe, app.pipe);
  const opening = app.openApp({ version: VERSION, connectTo: relayPipe });
  await waitUntil("the app to ask for the tasks", () => relay.seen.askedForTasks, START_TIMEOUT_MS);
  app.startDaemon();
  await waitUntil("the daemon", () => isDaemonListening(app.pipe));
  const page = await opening;
  const { isRight, detail } = await compareBoard(app, page);
  const overtaken = TITLES.filter((title) => relay.seen.answeredStages[title] !== "developing" && relay.seen.notifiedWhileHeld.has(`${title}=developing`));
  check(`late answer ${attempt}: updates that overtake the task list stay on the board`, isRight && overtaken.length > 0, `the late list said ${JSON.stringify(relay.seen.answeredStages)}, overtaken for ${overtaken.join(", ") || "none"}; ${detail}`);
  await page.shoot(`late-answer-${attempt}`);
  relay.stop();
}

async function withRunningTasks(use) {
  await withUpdatableApp({ name: "board-restart", releasesUrl: UNREACHABLE_RELEASES, shotsDir: SHOTS_DIR }, async (app) => {
    await app.openApp({ version: VERSION });
    for (const title of TITLES) await createTask(app.daemon, title);
    await waitUntil("both agents to start", () => TITLES.every((title) => app.agents.startsOf(title) >= 1), START_TIMEOUT_MS);
    await waitUntil("both sessions", async () => (await app.daemon("listRuns")).filter((run) => run.sessionId).length >= TITLES.length);
    await use(app);
    TITLES.forEach(app.agents.letFinish);
    await waitUntil("both tasks to end", async () => (await app.daemon("listTasks")).every((task) => task.stage === "done"), START_TIMEOUT_MS);
  });
}

async function reopen(app, attempt) {
  await stopEverything(app);
  const page = await app.openApp({ version: VERSION });
  const { isRight, detail } = await compareBoard(app, page);
  check(`reopen ${attempt} of ${TIMES}: the board shows what the daemon does`, isRight, detail);
  if (!isRight) await page.shoot(`stale-${attempt}`);
  else if (attempt === TIMES) await page.shoot("reopened");
}

await buildAppWhenOutdated();
for (let first = 1; first <= TIMES; first += REOPENINGS_PER_RUN) {
  await withRunningTasks(async (app) => {
    for (let attempt = first; attempt < first + REOPENINGS_PER_RUN && attempt <= TIMES; attempt += 1) await reopen(app, attempt);
  });
}
await withRunningTasks(async (app) => {
  for (const attempt of [1, 2]) await reopenThroughLateAnswers(app, attempt);
});
console.log(`${passed}/${total} passed, screenshots in ${SHOTS_DIR}`);
process.exitCode = passed === total ? 0 : 1;
