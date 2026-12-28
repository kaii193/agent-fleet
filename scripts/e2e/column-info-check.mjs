import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { PROJECTS, sampleTask } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-column-info-shots-")));
const HOUR_MS = 60 * 60_000;
const SETTLE_MS = 150;
const MAX_TABS = 80;
const WIDE = { width: 1600, height: 950 };
const NARROW = { width: 1100, height: 800 };
const TWO_COLUMNS = { width: 880, height: 600 };
const NOTHING_TO_DO = "Bạn không cần làm gì";
const COLUMNS = [
  { key: "needs-you", title: "Needs you", action: "Cần bạn quyết hoặc làm", groups: ["Decide or approve", "Rescue gave up", "Waiting for setup", "Pull request needs you"] },
  { key: "waiting", title: "Waiting", action: NOTHING_TO_DO, groups: ["Waiting for fix", "Queued", "On hold"] },
  { key: "working", title: "Agents working", action: NOTHING_TO_DO, groups: ["Planning", "Developing", "Checking", "Reviewing", "Retrying or waiting for rescue"] },
  { key: "finished", title: "Finished", action: NOTHING_TO_DO, groups: ["Waiting for merge", "Done", "Rejected", "No longer needed", "Archived"] },
];
const TASKS = [
  sampleTask("t-stopped", "Hoàn tiền đúng số", "failed", { failureReason: "The sample agent stopped", isStoppedByPerson: true }),
  sampleTask("t-queued", "Đổi màu nút đặt hàng", "backlog"),
  sampleTask("t-held", "Gửi thư nhắc lịch giao", "on-hold"),
  sampleTask("t-done", "Sửa lỗi chính tả trang chủ", "done"),
  sampleTask("t-rejected", "Thêm trò chơi vào giỏ hàng", "rejected"),
];

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const buttonOf = (key) => `[data-testid="column-info-button-${key}"]`;

const movePointer = async (page, { x, y }) => {
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await sleep(SETTLE_MS);
};
const pointAt = async (page, key) => movePointer(page, await page.centerOf(buttonOf(key)));
const movePointerAway = (page) => movePointer(page, { x: 2, y: 2 });

async function clickAt(page, point) {
  await movePointer(page, point);
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  await sleep(SETTLE_MS);
}
const clickIcon = async (page, key) => clickAt(page, await page.centerOf(buttonOf(key)));

async function pressKey(page, key, code, text) {
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(text && { text }) });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
  await sleep(SETTLE_MS);
}
const pressEnter = (page) => pressKey(page, "Enter", 13, "\r");
const pressEscape = (page) => pressKey(page, "Escape", 27);
const pressTab = (page) => page.press("Tab", 9);

const readPanels = (page) =>
  page.evaluate(`[...document.querySelectorAll('[data-testid^="column-info-panel-"]')].map((panel) => {
    const { left, top, right, bottom } = panel.getBoundingClientRect();
    const icon = panel.parentElement.querySelector("button").getBoundingClientRect();
    return {
      key: panel.dataset.testid.replace("column-info-panel-", ""),
      title: panel.querySelector(".column-info-title").textContent,
      action: panel.querySelector('[data-testid="column-info-action"]').textContent,
      groups: [...panel.querySelectorAll("dt")].map((name) => name.textContent),
      text: panel.innerText.replace(/\\s*\\n+\\s*/g, " | "),
      box: [left, top, right, bottom].map(Math.round),
      background: getComputedStyle(panel).backgroundColor,
      isInside: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight,
      isOnTop: [[left + 3, top + 12], [right - 3, bottom - 12]].every(([x, y]) => panel.contains(document.elementFromPoint(x, y))),
      isWhole: panel.scrollHeight <= panel.clientHeight,
      coversIcon: left < icon.right && right > icon.left && top < icon.bottom && bottom > icon.top,
    };
  })`);

const openKeys = async (page) => (await readPanels(page)).map((panel) => panel.key).join();

function isRightPanel(panels, column) {
  const [panel] = panels;
  return panels.length === 1 && panel.key === column.key && panel.title === column.title && panel.action.includes(column.action) && panel.groups.join() === column.groups.join();
}
const isFullyVisible = (panel) => Boolean(panel) && panel.isInside && panel.isOnTop && panel.isWhole && !panel.coversIcon;

const readBoard = (page) =>
  page.evaluate(`(() => {
    const boxOf = (element) => { const { x, y, width, height } = element.getBoundingClientRect(); return [x, y, width, height].join(); };
    return {
      groups: [...document.querySelectorAll('[data-testid^="task-group-toggle-"]')].map((toggle) => toggle.dataset.testid + "=" + toggle.getAttribute("aria-expanded")),
      cards: [...document.querySelectorAll('[data-testid="task-item"]')].map((card) => card.dataset.taskId + "@" + boxOf(card)),
      boxes: [...document.querySelectorAll(".task-column, .task-column-head, .task-column-head h2, .task-column-head .count, .task-group")].map(boxOf),
      isTaskOpen: Boolean(document.querySelector('[data-testid="task-detail"]')),
    };
  })()`);

async function openBoard(page) {
  await page.click("tab-tasks");
  await waitUntil("the time filter", () => page.exists("time-filter"));
  await page.type("time-filter", "all");
  await page.click("task-layout-board");
  await waitUntil("the board", () => page.exists("column-info-button-finished"));
}

async function checkHover(page) {
  for (const theme of ["light", "dark"]) {
    await page.type("theme-select", theme);
    for (const column of COLUMNS) {
      await pointAt(page, column.key);
      const panels = await readPanels(page);
      const [panel] = panels;
      check(`1 ${theme}, pointer on the icon of "${column.title}": its own explanation with every group`, isRightPanel(panels, column), panel?.text ?? "no panel");
      console.log(`     what to do: ${panel?.action}`);
      check(`1 ${theme}, "${column.title}": the whole panel is inside the window`, isFullyVisible(panel), `box ${panel?.box} in ${WIDE.width}x${WIDE.height}, background ${panel?.background}`);
      await page.shoot(`1-${theme}-${column.key}`);
      await movePointerAway(page);
      check(`1 ${theme}, "${column.title}": closes when the pointer leaves`, (await openKeys(page)) === "");
    }
  }
  await page.type("theme-select", "light");
}

async function checkClick(page) {
  for (const { key, title } of COLUMNS) {
    await clickIcon(page, key);
    await movePointerAway(page);
    const kept = await openKeys(page);
    await clickIcon(page, key);
    const closed = await openKeys(page);
    check(`2 "${title}": a click keeps it open, a second click closes it`, kept === key && closed === "", `after the click "${kept}", after the second "${closed}"`);
    await movePointerAway(page);
  }
  await clickIcon(page, "waiting");
  await pointAt(page, "finished");
  const whileHovering = await openKeys(page);
  await clickIcon(page, "finished");
  const afterClick = await openKeys(page);
  check("2 only one panel is open: a kept one survives the pointer on another icon, a click there replaces it", whileHovering === "waiting" && afterClick === "finished", `${whileHovering} → ${afterClick}`);
  await clickAt(page, { x: 2, y: 2 });
  check("2 a click outside closes it", (await openKeys(page)) === "");
}

async function checkSmallWindows(page) {
  for (const { width, height } of [NARROW, TWO_COLUMNS]) {
    await page.resize(width, height, "light");
    for (const column of COLUMNS) {
      await page.evaluate(`document.querySelector(${JSON.stringify(buttonOf(column.key))}).scrollIntoView({ block: "center" })`);
      await sleep(SETTLE_MS);
      await clickIcon(page, column.key);
      const panels = await readPanels(page);
      check(`3 ${width}x${height}, "${column.title}": the whole panel is inside the window`, isRightPanel(panels, column) && isFullyVisible(panels[0]), `box ${panels[0]?.box}`);
      await page.shoot(`3-${width}-${column.key}`);
      await clickIcon(page, column.key);
      check(`3 ${width}x${height}, "${column.title}": a second click closes it`, (await openKeys(page)) === "");
      await movePointerAway(page);
    }
  }
  await clickIcon(page, "finished");
  const beforeScroll = await openKeys(page);
  const iconBefore = await page.centerOf(buttonOf("finished"));
  await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...iconBefore, deltaX: 0, deltaY: -100 });
  await sleep(500);
  const iconAfter = await page.centerOf(buttonOf("finished"));
  check("3 scrolling the page closes it", beforeScroll === "finished" && iconAfter.y !== iconBefore.y && (await openKeys(page)) === "", `icon y ${iconBefore.y} → ${iconAfter.y}`);
  await movePointerAway(page);
  await page.resize(WIDE.width, WIDE.height, "light");
  await clickIcon(page, "finished");
  const beforeResize = await openKeys(page);
  await page.resize(WIDE.width - 100, WIDE.height, "light");
  check("3 resizing the window closes it", beforeResize === "finished" && (await openKeys(page)) === "");
  await page.resize(WIDE.width, WIDE.height, "light");
  await movePointerAway(page);
}

const focusedTestId = (page) => page.evaluate("document.activeElement?.dataset.testid ?? null");

async function tabTo(page, testId) {
  for (let count = 1; count <= MAX_TABS; count++) {
    await pressTab(page);
    if ((await focusedTestId(page)) === testId) return count;
  }
  return null;
}

async function checkKeyboard(page) {
  await page.evaluate("document.activeElement?.blur()");
  for (const { key, title } of COLUMNS) {
    const testId = `column-info-button-${key}`;
    const tabs = await tabTo(page, testId);
    check(`4 "${title}": Tab reaches the icon`, tabs !== null, `after ${tabs} Tab`);
    const { role, name } = await page.accessibilityOf(testId);
    check(`4 "${title}": a screen reader reads its name`, role === "button" && name === `Giải thích cột ${title}`, `${role} "${name}"`);
    await pressEnter(page);
    const opened = await openKeys(page);
    check(`4 "${title}": Enter opens it`, opened === key, `open: "${opened}"`);
    if (key === "needs-you") await page.shoot("4-keyboard");
    await pressEscape(page);
    const afterEscape = await openKeys(page);
    const focused = await focusedTestId(page);
    check(`4 "${title}": Esc closes it and the focus stays on the icon`, afterEscape === "" && focused === testId, `open: "${afterEscape}", focus: ${focused}`);
  }
  await pressEnter(page);
  const beforeTab = await openKeys(page);
  await pressTab(page);
  await sleep(SETTLE_MS);
  check("4 moving the focus elsewhere closes it", beforeTab === "finished" && (await openKeys(page)) === "", `focus: ${await focusedTestId(page)}`);
}

async function checkEscapeWithOpenTask(page) {
  await page.evaluate(`document.querySelector('[data-task-id="t-queued"]').click()`);
  await waitUntil("the task", () => page.exists("task-detail"));
  await page.evaluate(`document.querySelector(${JSON.stringify(buttonOf("waiting"))}).focus()`);
  await pressEnter(page);
  const opened = await openKeys(page);
  await pressEscape(page);
  const first = { panel: await openKeys(page), task: await page.exists("task-detail") };
  await pressEscape(page);
  const isTaskOpen = await page.exists("task-detail");
  check("5 with a task open, the first Esc closes only the panel, the second closes the task", opened === "waiting" && first.panel === "" && first.task && !isTaskOpen, `after the first: panel "${first.panel}", task open ${first.task}; after the second: task open ${isTaskOpen}`);
}

async function checkBoardUntouched(page) {
  await movePointerAway(page);
  const before = await readBoard(page);
  console.log(`     before: ${before.groups.join(", ")}; cards ${before.cards.length}; task open ${before.isTaskOpen}`);
  for (const { key, title } of COLUMNS) {
    await clickIcon(page, key);
    const opened = await openKeys(page);
    const during = await readBoard(page);
    await clickIcon(page, key);
    await movePointerAway(page);
    const after = await readBoard(page);
    const isSame = [during, after].every((board) => JSON.stringify(board) === JSON.stringify(before));
    check(`6 clicking the icon of "${title}" toggles no group, opens no task and moves nothing`, opened === key && before.groups.length > 0 && before.cards.length > 0 && !before.isTaskOpen && isSame, `after: ${after.groups.join(", ")}; cards ${after.cards.length}; task open ${after.isTaskOpen}`);
  }
}

await buildAppWhenOutdated();
try {
  const createState = () => ({ tasks: TASKS, runs: [], pausedUntil: new Date(Date.now() + HOUR_MS).toISOString() });
  await withIsolatedApp({ name: "column-info", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: WIDE }, async ({ page }) => {
    await openBoard(page);
    await checkHover(page);
    await checkClick(page);
    await checkSmallWindows(page);
    await checkKeyboard(page);
    await checkEscapeWithOpenTask(page);
    await checkBoardUntouched(page);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
console.log(results.every(Boolean) ? "PASS" : "FAIL");
process.exit(results.every(Boolean) ? 0 : 1);
