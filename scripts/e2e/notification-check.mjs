import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { startReleaseServer } from "../lib/update-fixture.mjs";
import { DONE_ELSEWHERE_LABEL } from "../../packages/app/src/renderer/src/task-menu.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { bodyWithBoxes, changePullRequest, createFakeRepository, FAKE_GH, openPullRequest, PASSING_CI, PENDING_CI, pullRequestIn, SETUP_KEY, urlOf } from "./setup-gate-samples.ts";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-notification-shots-")));
const SHOP = "p-shop";
const WEB = "p-web";
const PROJECTS = [{ id: SHOP, name: "shop" }, { id: WEB, name: "web" }];
const VIEWPORT = { width: 1500, height: 900 };
const NARROW_WIDTH = 1100;
const QUIET_MS = 12_000;
const ANNOUNCE_TIMEOUT_MS = 15_000;
const ESCAPE = 27;
const OFFERED_VERSION = "99.0.1";
const FILTER_KEY = "agent-fleet.filter";
const FILLER_NUMBERS = Array.from({ length: 24 }, (_unused, index) => 101 + index);
const STANDALONE = { number: 20, title: "Cập nhật trang thanh toán" };
const MERGED = { number: 21, title: "Sửa lỗi chính tả ở chân trang" };
const LINKED = { number: 22, title: "Thêm bản đồ cửa hàng" };
const CONFLICTING = { number: 23, title: "Đổi màu nút đặt hàng" };
const QUESTION = "Chọn định dạng file: CSV hay Excel?";
const PLANNER_DECISION = "Dùng CSV vì khách đã quen với file này.";
const RESCUER_DECISION = "Giữ nguyên cột ngày để báo cáo cũ vẫn đọc được.";
const CRITERION = "`src/cart/cart-summary.tsx` hiện đúng tổng tiền mà packages/shop/src/compute-total.ts:42 trả về — Bằng chứng: Script `node scripts/check-total.mjs` in PASS";
const SHORT_CRITERION = "cart-summary.tsx hiện đúng tổng tiền mà compute-total.ts trả về";
const DRAFTED_TITLE = "Thêm trang liên hệ";
const DRAFTED_PROMPT = "Kiểm lại trang giỏ hàng";
const MENU_TASK_ID = "criteria";
const TITLES = {
  export: "Xuất đơn hàng ra file",
  decided: "Báo cáo doanh thu theo tuần",
  retrying: "Đồng bộ kho hàng",
  repeated: "Lọc đơn hàng theo ngày",
  linked: LINKED.title,
  first: "Thêm trang khuyến mãi",
  second: "Đổi giờ mở cửa",
  third: "Nhắc khách đánh giá",
  whileOff: "Tính phí giao hàng",
  offAfterRestart: "Thẻ thành viên",
  onAgain: "Mã giảm giá sinh nhật",
  criteria: "Hiện tổng tiền trong giỏ hàng",
};

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const RECORD_NOTIFICATIONS = `(() => {
  window.__shown = [];
  window.Notification = class {
    constructor(title, options) {
      this.title = title;
      this.body = options?.body ?? "";
      window.__shown.push(this);
    }
  };
})();`;

let shop;
const overrides = new Map();
const changeTask = (task) => ({ ...task, ...overrides.get(task.id) });

function clearReview({ number, title }, headSha, changes = {}) {
  return { id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "pending", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Thay đổi ổn.", reviewPath: null, reviewError: null, decision: "waiting", reasons: ["CI is still running"], checkedAt: new Date().toISOString(), mergedAt: null, fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, statusComment: null, ...changes };
}

function createState({ work, dataDir }) {
  shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const open = ({ number, title }) => openPullRequest(shop, number, title, "Không có việc nào.", { checks: PENDING_CI });
  const plain = [...FILLER_NUMBERS.map((number) => ({ number, title: `Thay đổi nhỏ số ${number}` })), MERGED, LINKED, STANDALONE];
  const reviews = plain.map((pullRequest) => clearReview(pullRequest, open(pullRequest)));
  const conflictingSha = open(CONFLICTING);
  reviews.push(clearReview(CONFLICTING, conflictingSha, { fixRequestedSha: conflictingSha }));
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(reviews));
  const at = new Date().toISOString();
  return {
    runs: [{ id: "run-sample-1", projectId: SHOP, prompt: "Sửa trang giỏ hàng", worktreeName: "sample", status: "failed", createdAt: at, startedAt: at, finishedAt: at, sessionId: null, worktreePath: null, baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: "Mẫu" }],
    tasks: Object.entries(TITLES).map(([id, title]) => makeTask({ id, title, homeProjectId: SHOP, stage: "on-hold", createdAt: at, updatedAt: at, criteria: id === "criteria" ? [CRITERION] : [] })),
    workerSettings: [{ id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }],
  };
}

const notificationsOf = (page) => page.evaluate(`window.__shown.map(({ title, body }) => ({ title, body }))`);
const clickNotification = (page, index) => page.evaluate(`window.__shown[${index}].onclick()`);
const openTaskOf = (page) => page.evaluate(`document.querySelector('[data-testid="task-detail"]')?.dataset.taskId ?? null`);
const countOf = async (page) => Number.parseInt(await page.text("needs-you-count"), 10);
const isSwitchOn = async (page) => (await page.evaluate(`document.querySelector('[data-testid="notification-switch"]').getAttribute("aria-checked")`)) === "true";
const describe = (notifications) => (notifications.length === 0 ? "no notification" : notifications.map(({ title, body }) => `"${title}: ${body}"`).join(" | "));

async function closeTask(page) {
  await page.press("Escape", ESCAPE);
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));
}

function createDriver(session) {
  const update = async (taskId, changes) => {
    overrides.set(taskId, { ...overrides.get(taskId), updatedAt: new Date().toISOString(), ...changes });
    const task = (await session.daemon("listTasks")).find((candidate) => candidate.id === taskId);
    session.sendToApp({ notification: "task-updated", task: changeTask(task) });
  };
  const askPerson = (taskId, question = QUESTION) => update(taskId, { stage: "failed", needsPerson: question });
  const checkPullRequests = () => session.daemon("reviewPullRequestsNow");
  return { ...session, update, askPerson, checkPullRequests };
}

async function shownAfter(page, change) {
  const before = (await notificationsOf(page)).length;
  await change();
  await sleep(QUIET_MS);
  return (await notificationsOf(page)).slice(before);
}

async function recordNotifications(page, reloadPage) {
  await page.runOnEveryNewDocument(RECORD_NOTIFICATIONS);
  await reloadPage();
  await waitUntil("the header count", () => page.exists("needs-you-count"));
}

const WINDOW = `require("electron").BrowserWindow.getAllWindows()[0]`;
const HIDDEN_WAYS = [
  { name: "minimized", hide: "minimize", isGone: `${WINDOW}.isMinimized()` },
  { name: "hidden in the tray", hide: "hide", isGone: `!${WINDOW}.isVisible()` },
];

async function checkTaskNotification({ page, askPerson, openMain }) {
  const shown = await shownAfter(page, () => askPerson("export"));
  check("1 a task that starts to need a person gives one notification with its title and what to do", shown.length === 1 && shown[0].title.includes(TITLES.export) && shown[0].body.includes(QUESTION), describe(shown));
  const main = await openMain();
  for (const { name, hide, isGone } of HIDDEN_WAYS) {
    await page.click("tab-workers");
    await main.evaluate(`${WINDOW}.${hide}()`);
    await waitUntil(`the window to be ${name}`, () => main.evaluate(isGone));
    await clickNotification(page, 0);
    await waitUntil("the window to come back", () => main.evaluate(`${WINDOW}.isVisible() && !${WINDOW}.isMinimized()`)).catch(() => null);
    const [isVisible, isMinimized] = await main.evaluate(`[${WINDOW}.isVisible(), ${WINDOW}.isMinimized()]`);
    const opened = await openTaskOf(page);
    check(`1 a click while the window is ${name} shows it and opens that task`, isVisible && !isMinimized && opened === "export", `visible=${isVisible}, minimized=${isMinimized}, open task=${opened}`);
    await closeTask(page);
  }
  main.close();
}

const readRow = (page, url) =>
  page.evaluate(`(() => {
    const row = document.querySelector('[data-pull-request-url="${url}"]');
    const box = row.getBoundingClientRect();
    const board = row.closest(".board").getBoundingClientRect();
    const marked = [...document.querySelectorAll('[data-testid="delivery-row"][aria-current="true"]')].map((entry) => entry.dataset.pullRequestUrl);
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), from: Math.round(Math.max(0, board.top)), to: Math.round(Math.min(innerHeight, board.bottom)), marked, outline: getComputedStyle(row).outlineStyle };
  })()`);

async function checkPullRequestNotification({ page, checkPullRequests }) {
  const url = urlOf(STANDALONE.number);
  await page.click("tab-prs");
  const before = await waitUntil("the row", () => readRow(page, url).catch(() => null));
  await page.click("tab-tasks");
  const shown = await shownAfter(page, async () => {
    changePullRequest(shop, STANDALONE.number, { checks: PASSING_CI, body: bodyWithBoxes([SETUP_KEY]) });
    await checkPullRequests();
  });
  check("2 a pull request with no task that needs a person gives one notification", shown.length === 1 && shown[0].title.includes(STANDALONE.title) && shown[0].body.includes("MAP_API_KEY"), describe(shown));
  await clickNotification(page, (await notificationsOf(page)).length - 1);
  await waitUntil("the marked row", async () => (await readRow(page, url).catch(() => null))?.marked.length > 0);
  await sleep(300);
  const after = await readRow(page, url);
  const isInView = after.top >= after.from && after.bottom <= after.to;
  check("2 a click opens the PRs tab with that row marked and in view; it started below the fold", before.top >= before.to && isInView && after.marked.join() === url && after.outline === "solid", `the row was at ${before.top}-${before.bottom} px and is at ${after.top}-${after.bottom} px, visible area ${after.from}-${after.to} px, marked ${after.marked.join()}`);
  await page.shoot("pull-request-row");
  await page.evaluate(`document.querySelector('[data-testid="delivery-row"]').scrollIntoView()`);
  await clickNotification(page, (await notificationsOf(page)).length - 1);
  await sleep(300);
  const again = await readRow(page, url);
  check("2 a second click scrolls to the row again", again.top >= again.from && again.bottom <= again.to, `${again.top}-${again.bottom} px`);
  await page.click("tab-tasks");
}

async function checkSilentCases({ page, update, checkPullRequests }) {
  const decisionAt = (by, note, minute) => ({ by, note, reason: null, at: `2026-12-24T10:0${minute}:00.000Z` });
  const planned = decisionAt("planner", PLANNER_DECISION, 1);
  await update("decided", { stage: "developing" });
  const afterDecisions = await shownAfter(page, async () => {
    await update("decided", { decisions: [planned] });
    await sleep(300);
    await update("decided", { decisions: [planned, decisionAt("rescue-worker", RESCUER_DECISION, 2)] });
  });
  check("3 decisions by the planner and by the rescue worker give no notification", afterDecisions.length === 0, describe(afterDecisions));
  await page.click("tab-tasks");
  await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="decided"]').click()`);
  await waitUntil("the task detail", () => page.exists("task-detail"));
  await page.evaluate(`document.querySelectorAll('[data-testid="task-detail"] details').forEach((fold) => { fold.open = true; })`);
  await sleep(200);
  const decisions = await page.evaluate(`document.querySelector('[data-testid="task-decisions"]')?.innerText ?? ""`);
  await page.evaluate(`document.querySelector('[data-testid="task-decisions"]')?.scrollIntoView({ block: "center" })`);
  await page.shoot("decisions");
  check("3 both decisions can be read on the task detail page", decisions.includes(PLANNER_DECISION) && decisions.includes(RESCUER_DECISION), decisions.replace(/\s+/g, " "));
  await closeTask(page);

  const afterRetry = await shownAfter(page, () => update("retrying", { stage: "failed", isRetryable: true, failureReason: "The connection was lost" }));
  const group = await page.evaluate(`document.querySelector('[data-task-id="retrying"]')?.closest(".task-group")?.dataset.testid`);
  check("3 a task that retries by itself gives no notification", afterRetry.length === 0 && group === "task-group-retrying", `${describe(afterRetry)}, on the board in ${group}`);

  const afterMerge = await shownAfter(page, async () => {
    changePullRequest(shop, MERGED.number, { checks: PASSING_CI });
    await checkPullRequests();
  });
  const { state } = pullRequestIn(shop, MERGED.number);
  check("3 a pull request the worker merges by itself gives no notification", afterMerge.length === 0 && state === "MERGED", `${describe(afterMerge)}, #${MERGED.number} is ${state}`);
}

async function checkOncePerThing({ page, update, askPerson, checkPullRequests }) {
  const repeated = await shownAfter(page, async () => {
    for (const round of [1, 2, 3]) {
      await askPerson("repeated", `${QUESTION} (${round})`);
      await sleep(300);
    }
    await sleep(QUIET_MS);
    for (const round of [4, 5]) await askPerson("repeated", `${QUESTION} (${round})`);
  });
  check("4 five updates of one task, before and after it was announced, give one notification", repeated.length === 1 && repeated[0].title.includes(TITLES.repeated), describe(repeated));

  const fromWorker = await shownAfter(page, async () => {
    changePullRequest(shop, LINKED.number, { checks: PASSING_CI, body: bodyWithBoxes([SETUP_KEY]) });
    await checkPullRequests();
  });
  const at = new Date().toISOString();
  const facts = { setupTodos: [SETUP_KEY], isDraft: false, mergeable: "UNKNOWN", checks: "pending", failingChecks: [], checkedAt: at };
  const landings = [{ projectId: SHOP, branch: `feat/pr-${LINKED.number}`, prUrl: urlOf(LINKED.number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null, pullRequest: facts }];
  const afterLink = await shownAfter(page, async () => {
    await update("linked", { stage: "landing", landings });
    await sleep(500);
    await update("linked", { stage: "done" });
  });
  const group = await page.evaluate(`document.querySelector('[data-task-id="linked"]')?.closest(".task-group")?.dataset.testid`);
  check("4 a pull request announced by the worker is not announced again when a task gets it", fromWorker.length === 1 && afterLink.length === 0 && group === "task-group-setup", `from the worker ${describe(fromWorker)}; after the link ${describe(afterLink)}; the task is in ${group}`);

  const conflicting = await shownAfter(page, async () => {
    changePullRequest(shop, CONFLICTING.number, { checks: PASSING_CI, mergeable: "CONFLICTING" });
    await checkPullRequests();
  });
  const countBefore = await countOf(page);
  const recomputed = await shownAfter(page, async () => {
    changePullRequest(shop, CONFLICTING.number, { mergeable: "UNKNOWN" });
    await checkPullRequests();
    await waitUntil("the count to drop", async () => (await countOf(page)) === countBefore - 1);
    changePullRequest(shop, CONFLICTING.number, { mergeable: "CONFLICTING" });
    await checkPullRequests();
    await waitUntil("the count to come back", async () => (await countOf(page)) === countBefore);
  });
  check("4 a pull request is not announced again after GitHub works out its mergeability once more", conflicting.length === 1 && recomputed.length === 0, `first ${describe(conflicting)}; after UNKNOWN and back ${describe(recomputed)}`);
}

async function openMenuOf(page, taskId) {
  await page.click("tab-tasks");
  const card = `document.querySelector('[data-testid="task-item"][data-task-id="${taskId}"]')`;
  await waitUntil("the card", () => page.evaluate(`Boolean(${card})`));
  await waitUntil("the scroll event of the tab change, which closes a menu, to pass", async () => {
    if (!(await page.exists("context-menu"))) await page.evaluate(`${card}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 600, clientY: 300 }))`);
    await sleep(300);
    return page.exists("context-menu");
  });
}

async function chooseInMenu(page, taskId, label) {
  await openMenuOf(page, taskId);
  await page.evaluate(`[...document.querySelectorAll('[data-testid="context-menu"] button')].find((button) => button.textContent === ${JSON.stringify(label)}).click()`);
}

const COVERS = [
  {
    name: "a run detail",
    testId: "run-detail",
    open: async (page) => {
      await page.click("tab-fleet");
      await waitUntil("the run", () => page.exists("attention-item"));
      await page.click("attention-item");
    },
  },
  {
    name: "a task detail",
    testId: "task-detail",
    open: async (page) => {
      await page.click("tab-tasks");
      await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="${MENU_TASK_ID}"]').click()`);
    },
  },
  {
    name: "a half-written new task",
    testId: "task-title-input",
    draft: { reopen: "open-new-task", text: DRAFTED_TITLE, repository: "task-project-select" },
    open: async (page) => {
      await page.click("open-new-task");
      await page.type("task-title-input", DRAFTED_TITLE);
    },
  },
  {
    name: "a half-written quick run",
    testId: "run-prompt-input",
    draft: { reopen: "open-new-run", text: DRAFTED_PROMPT, repository: "run-project-select" },
    open: async (page) => {
      await page.click("open-new-run");
      await page.type("run-prompt-input", DRAFTED_PROMPT);
    },
  },
  { name: "the done-elsewhere form", testId: "done-elsewhere-form", open: (page) => chooseInMenu(page, MENU_TASK_ID, DONE_ELSEWHERE_LABEL) },
  { name: "a question to confirm", testId: "confirm-dialog", open: (page) => chooseInMenu(page, MENU_TASK_ID, "Delete task") },
  { name: "a task menu", testId: "context-menu", open: (page) => openMenuOf(page, MENU_TASK_ID) },
  { name: "the update dialog", testId: "update-dialog", open: (page) => page.click("update-button") },
];

const readCovering = (page, targetSelector) =>
  page.evaluate(`(() => {
    const target = document.querySelector('${targetSelector}');
    if (!target) return { isOnTop: false, others: [], onTop: "the target is not there" };
    const box = target.getBoundingClientRect();
    const onTop = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const others = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')].filter((element) => element.getClientRects().length > 0 && !element.contains(target)).map((element) => element.getAttribute("aria-label") ?? element.dataset.testid);
    return { isOnTop: target.contains(onTop), others, onTop: onTop?.className };
  })()`);

const rowSelectorOf = ({ number }) => `[data-pull-request-url="${urlOf(number)}"][aria-current="true"]`;
const taskSelectorOf = (taskId) => `[data-testid="task-detail"][data-task-id="${taskId}"]`;

const repositoryOf = (page, { repository }) => page.evaluate(`document.querySelector('[data-testid="${repository}"]').value`);

async function checkDraftIsKept(page, criterion, { name, testId, draft }, repositoryBefore) {
  await page.click(draft.reopen);
  const kept = await waitUntil("the draft", () => page.evaluate(`(() => { const field = document.querySelector('[data-testid="${testId}"]'); return field?.getClientRects().length > 0 && { text: field.value }; })()`));
  const repository = await repositoryOf(page, draft);
  check(`${criterion} ${name} is still there after the click, for the same repository`, kept.text === draft.text && repository === repositoryBefore, `"${kept.text}", repository ${repositoryBefore} -> ${repository}`);
  await page.shoot(`draft-kept-${criterion}-${testId}`);
  await page.press("Escape", ESCAPE);
  await waitUntil("the form to close", async () => !(await page.exists(testId)));
}

async function filterByRepository(page, name) {
  await page.evaluate(`[...document.querySelectorAll('[data-testid="project-item"]')].find((item) => item.textContent.includes("${name}")).click()`);
  await waitUntil("the filter", () => page.evaluate(`document.querySelector("header.top h1").textContent.endsWith("${name}")`));
}

async function checkNothingCovers({ page, daemon }) {
  const shown = await notificationsOf(page);
  const indexOf = (title) => shown.findIndex((notification) => notification.title.includes(title));
  const targets = [
    { criterion: 2, name: "pull request", index: indexOf(STANDALONE.title), selector: rowSelectorOf(STANDALONE), shot: "pull-request-over" },
    { criterion: 1, name: "task", index: indexOf(TITLES.export), selector: taskSelectorOf("export"), shot: "task-over" },
  ];
  for (const { criterion, name, index, selector, shot } of targets) {
    for (const cover of COVERS) {
      await cover.open(page);
      await waitUntil(cover.name, () => page.exists(cover.testId));
      const repositoryBefore = cover.draft && (await repositoryOf(page, cover.draft));
      await clickNotification(page, index);
      await sleep(400);
      const { isOnTop, others, onTop } = await readCovering(page, selector);
      check(`${criterion} a click on a ${name} notification while ${cover.name} is open shows the ${name} with nothing over it`, isOnTop && others.length === 0, `on top: ${onTop}; still open: ${others.join(", ") || "nothing"}`);
      if (cover.testId === "run-detail") await page.shoot(`${shot}-run-detail`);
      if (!isOnTop || others.length > 0) await page.shoot(`${shot}-${cover.testId}-failed`);
      if (cover.draft && isOnTop) {
        await closeEverything(page);
        await checkDraftIsKept(page, criterion, cover, repositoryBefore);
      }
      await closeEverything(page);
    }
  }
  const isTaskKept = (await daemon("listTasks")).some((task) => task.id === MENU_TASK_ID);
  check("2 the question that a click closed counts as Cancel", isTaskKept, `the task is ${isTaskKept ? "still there" : "deleted"}`);
}

async function closeEverything(page) {
  for (let presses = 0; presses < 4; presses++) await page.press("Escape", ESCAPE);
  await waitUntil("every dialog to close", () => page.evaluate(`![...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')].some((element) => element.getClientRects().length > 0)`));
}

async function checkGroup({ page, askPerson, reloadPage }) {
  await page.evaluate(`localStorage.setItem("${FILTER_KEY}", ${JSON.stringify(JSON.stringify({ kind: "project", id: WEB }))})`);
  await reloadPage();
  await waitUntil("the header count", () => page.exists("needs-you-count"));
  await page.click("tab-tasks");
  await page.click("task-layout-list");
  await page.click("tab-workers");
  const ids = ["first", "second", "third"];
  const shown = await shownAfter(page, async () => {
    for (const id of ids) {
      await askPerson(id);
      await sleep(1_000);
    }
  });
  check("5 three things within 10 seconds give one notification that says 3", shown.length === 1 && shown[0].title.includes("3") && ids.every((id) => shown[0].body.includes(TITLES[id])), describe(shown));
  await clickNotification(page, (await notificationsOf(page)).length - 1);
  await sleep(500);
  const view = await page.evaluate(`({ tab: document.querySelector('[data-testid="tab-tasks"]').getAttribute("aria-selected"), layout: document.querySelector('[data-testid="task-layout-board"]')?.getAttribute("aria-selected"), cards: ${JSON.stringify(ids)}.filter((id) => document.querySelector('[data-testid="task-item"][data-task-id="' + id + '"]')) })`);
  const opened = await openTaskOf(page);
  check("5 a click opens the board with the three tasks, though a filter hid them, and no single task", view.tab === "true" && view.layout === "true" && view.cards.length === ids.length && opened === null, `${JSON.stringify(view)}, open task=${opened}`);
  await page.shoot("group-opens-board");
  for (const cover of COVERS) {
    if (cover.draft) await filterByRepository(page, "web");
    await cover.open(page);
    await waitUntil(cover.name, () => page.exists(cover.testId));
    const repositoryBefore = cover.draft && (await repositoryOf(page, cover.draft));
    if (cover.draft) check(`5 ${cover.name} starts with the filtered repository`, repositoryBefore === WEB, repositoryBefore);
    await clickNotification(page, (await notificationsOf(page)).length - 1);
    await sleep(400);
    const { isOnTop, others, onTop } = await readCovering(page, '[data-testid="task-item"][data-task-id="first"]');
    check(`5 a click on the grouped notification while ${cover.name} is open shows the board with nothing over it`, isOnTop && others.length === 0, `on top: ${onTop}; still open: ${others.join(", ") || "nothing"}`);
    if (cover.draft) await checkDraftIsKept(page, 5, cover, repositoryBefore);
    await closeEverything(page);
  }
}

const HEADER_OVERLAPS = `(() => {
  const boxes = [...document.querySelector("header.top").children].map((element) => ({ name: element.dataset.testid ?? element.className ?? element.tagName, box: element.getBoundingClientRect() }));
  const outside = boxes.filter(({ box }) => box.right > innerWidth).map(({ name }) => name);
  const overlapping = boxes.flatMap((left, index) => boxes.slice(index + 1).filter(({ box }) => box.left < left.box.right - 1 && left.box.left < box.right - 1 && box.top < left.box.bottom - 1 && left.box.top < box.bottom - 1).map((right) => left.name + "/" + right.name));
  return [...outside, ...overlapping];
})()`;

async function checkSwitch(driver) {
  const { page, askPerson, restartApp } = driver;
  const wasOn = await isSwitchOn(page);
  const { role, name } = await page.accessibilityOf("notification-switch");
  check("6 notifications are on by default", wasOn && role === "switch", `${role} "${name}", on=${wasOn}`);
  await page.click("notification-switch");
  const countBefore = await countOf(page);
  const whileOff = await shownAfter(page, () => askPerson("whileOff"));
  const countOff = await countOf(page);
  check("6 switched off: a new thing gives no notification and the header counts it", !(await isSwitchOn(page)) && whileOff.length === 0 && countOff === countBefore + 1, `${describe(whileOff)}, count ${countBefore} -> ${countOff}`);
  await page.shoot("switch-off");
  await page.resize(NARROW_WIDTH, VIEWPORT.height, "light");
  const overlaps = await page.evaluate(HEADER_OVERLAPS);
  await page.shoot("switch-off-narrow");
  check(`6 nothing in the header overlaps at ${NARROW_WIDTH} px`, overlaps.length === 0, overlaps.join(", "));

  const reopened = await restartApp();
  await waitUntil("the header count", () => reopened.exists("needs-you-count"));
  const isOffAfterRestart = !(await isSwitchOn(reopened));
  await recordNotifications(reopened, driver.reloadPage);
  const afterRestart = await shownAfter(reopened, () => askPerson("offAfterRestart"));
  const countAfterRestart = await countOf(reopened);
  check("6 opened again: still off, no notification, and the header counts the new thing", isOffAfterRestart && afterRestart.length === 0 && countAfterRestart === countOff + 1, `off=${isOffAfterRestart}, ${describe(afterRestart)}, count ${countOff} -> ${countAfterRestart}`);
  await reopened.shoot("switch-off-after-restart");
  const afterSwitchOn = await shownAfter(reopened, () => reopened.click("notification-switch"));
  check("6 switching on again announces nothing old", (await isSwitchOn(reopened)) && afterSwitchOn.length === 0, describe(afterSwitchOn));
  await askPerson("onAgain");
  await waitUntil("the notification after switching on", async () => (await notificationsOf(reopened)).length > 0, ANNOUNCE_TIMEOUT_MS).catch(() => null);
  const onAgain = await notificationsOf(reopened);
  check("6 and a new thing is announced again", onAgain.length === 1 && onAgain[0].title.includes(TITLES.onAgain), describe(onAgain));
  return reopened;
}

async function checkCriterion(page) {
  await page.click("tab-tasks");
  await page.click("task-layout-board");
  await waitUntil("the card", () => page.evaluate(`Boolean(document.querySelector('[data-testid="task-item"][data-task-id="criteria"]'))`));
  await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="criteria"]').click()`);
  await waitUntil("the criteria", () => page.exists("criterion"));
  const text = await page.evaluate(`document.querySelector(".criterion-outcome").textContent`);
  check("7 a criterion names its files without folders and without (tệp)", text === SHORT_CRITERION, text);
  await page.evaluate(`document.querySelector('[data-testid="task-acceptance"]').scrollIntoView({ block: "center" })`);
  await page.shoot("criteria");
  await page.evaluate(`document.querySelector('[data-testid="criterion"] > summary').click()`);
  const body = await page.text("criterion-body");
  check("7 the opened criterion keeps the full path", body.includes("src/cart/cart-summary.tsx") && body.includes("packages/shop/src/compute-total.ts:42"), body.slice(0, 160));
}

await buildAppWhenOutdated();
const releases = await startReleaseServer();
releases.state.releases = [releases.releaseOf(OFFERED_VERSION)];
await withIsolatedApp({ name: "notifications", projects: PROJECTS, createState, environment: { AGENT_FLEET_GH: FAKE_GH, AGENT_FLEET_UPDATE_TEST_API: releases.releasesUrl }, shotsDir: SHOTS, changeTask, viewport: VIEWPORT }, async (session) => {
  await waitUntil("the header count", () => session.page.exists("needs-you-count"));
  await waitUntil("the update button", () => session.page.exists("update-button"));
  await recordNotifications(session.page, session.reloadPage);
  const driver = createDriver(session);
  await checkTaskNotification(driver);
  await checkPullRequestNotification(driver);
  await checkSilentCases(driver);
  await checkOncePerThing(driver);
  await checkNothingCovers(driver);
  await checkGroup(driver);
  await checkCriterion(await checkSwitch(driver));
});
await releases.stop();
const failed = results.filter((passed) => !passed).length;
console.log(`${results.length - failed}/${results.length} checks passed; screenshots in ${SHOTS}`);
process.exit(failed > 0 ? 1 : 0);
