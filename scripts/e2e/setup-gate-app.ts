import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { bodyWithBoxes, changePullRequest, createFakeRepository, FAILING_CI, FAKE_GH, openPullRequest, PENDING_CI, pullRequestIn, SETUP_KEY, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";

const SHOP = "p-shop";
const WEB = "p-web";
const OPEN_PORT = "[before-merge] Mở cổng 8443 trên server staging";
const DIALOG_ANIMATION_MS = 400;
const VIEWPORT = { width: 1500, height: 1000 };
const TALL_VIEWPORT = { width: 1500, height: 1500 };
const ANNOUNCE_TIMEOUT_MS = 15_000;
const ANNOUNCED = "agent-fleet.announced";
const TABS = ["fleet", "tasks", "prs", "workers", "agents", "workflows"];
const MAP = "Hiện bản đồ cửa hàng";
const REFUSED = "Gửi hoá đơn qua email";
const PENDING = "Thêm trang khuyến mãi";
const FAILING = "Lọc đơn hàng theo ngày";
const OUTSIDE = "Đổi màu nút đặt hàng";
const FEATURE = "Tính năng: thẻ thành viên";
const QUESTION = "Xuất danh sách khách hàng";
const PERSONAL = "Cập nhật cổng thanh toán thử";
const TASKS_NEEDING_YOU = [MAP, REFUSED, FAILING, OUTSIDE, FEATURE, QUESTION];

const COUNT_NOTIFICATIONS = `(() => {
  window.__shown = [];
  window.Notification = class {
    constructor(title, options) {
      this.title = title;
      this.body = options?.body ?? "";
      window.__shown.push(this);
    }
  };
})();`;
const RECORD_TRAY = `(() => {
  const { Tray } = require("electron");
  if (globalThis.__tray) return true;
  globalThis.__tray = {};
  const { setToolTip, setImage } = Tray.prototype;
  Tray.prototype.setToolTip = function (text) { globalThis.__tray.tooltip = text; return setToolTip.call(this, text); };
  Tray.prototype.setImage = function (image) { globalThis.__tray.image = image.toPNG().toString("base64"); return setImage.call(this, image); };
  return true;
})()`;

interface Page {
  events: Array<{ method: string; params: { data: object } }>;
  evaluate: (expression: string) => Promise<any>;
  send: (method: string, params?: object) => Promise<any>;
  centerOf: (selector: string) => Promise<{ x: number; y: number }>;
  exists: (testId: string) => Promise<boolean>;
  text: (testId: string) => Promise<string | null>;
  click: (testId: string) => Promise<void>;
  shoot: (name: string) => Promise<void>;
  resize: (width: number, height: number, theme: "light" | "dark") => Promise<void>;
  runOnEveryNewDocument: (source: string) => Promise<void>;
  startReload: () => Promise<void>;
}

interface AppSession {
  page: Page;
  requests: Array<{ method: string; ok: boolean | null }>;
  restartApp: () => Promise<Page>;
  openMain: () => Promise<{ evaluate: (expression: string) => Promise<any>; close: () => void }>;
}

function doneTask(id: string, title: string, number: number, projectId = SHOP, overrides: Partial<Task> = {}): Task {
  const at = new Date().toISOString();
  return makeTask({ id, homeProjectId: projectId, title, stage: "done", criteria: ["It works"], reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, landings: [{ projectId, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }], ...overrides });
}

function clearReview(number: number, title: string, headSha: string, overrides: Partial<PullRequestReview> = {}): PullRequestReview {
  return { id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [], manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Thay đổi ổn.", reviewPath: null, reviewError: null, decision: "waiting", reasons: [], checkedAt: new Date().toISOString(), mergedAt: null, fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, statusComment: null, ...overrides };
}

let shop: FakeRepository;

function createState({ work, dataDir }: { work: string; dataDir: string }): object {
  shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const web = createFakeRepository(join(work, "web-github"), join(work, "web"));
  const reviews = [
    clearReview(1, MAP, openPullRequest(shop, 1, MAP, bodyWithBoxes([SETUP_KEY, OPEN_PORT]))),
    clearReview(2, REFUSED, openPullRequest(shop, 2, REFUSED, bodyWithBoxes([SETUP_KEY]), { refuseWrite: true })),
    clearReview(3, PENDING, openPullRequest(shop, 3, PENDING, "Không có việc nào.", { checks: PENDING_CI })),
    clearReview(5, PERSONAL, openPullRequest(shop, 5, PERSONAL, bodyWithBoxes([OPEN_PORT]))),
    clearReview(6, FEATURE, openPullRequest(shop, 6, FEATURE, "Không có việc nào.")),
  ];
  const failingSha = openPullRequest(shop, 4, FAILING, "Không có việc nào.", { checks: FAILING_CI });
  reviews.push(clearReview(4, FAILING, failingSha, { fixRequestedSha: failingSha, unfixableReason: "Phải đổi cấu hình CI, agent không được sửa ở đó." }));
  openPullRequest(web, 101, OUTSIDE, "Không có việc nào.");
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(reviews));
  const feature = { integrationBranch: "feat/membership", criteria: [], reviewVerdict: null };
  return {
    runs: [],
    tasks: [
      doneTask("map", MAP, 1),
      doneTask("refused", REFUSED, 2),
      doneTask("pending", PENDING, 3),
      doneTask("failing", FAILING, 4),
      doneTask("feature", FEATURE, 6, SHOP, feature),
      doneTask("outside", OUTSIDE, 101, WEB),
      makeTask({ id: "question", homeProjectId: SHOP, title: QUESTION, stage: "failed", needsPerson: "Chọn định dạng file: CSV hay Excel?" }),
    ],
    workerSettings: [{ id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }],
  };
}

const groupOfCard = (page: Page, taskId: string): Promise<string | null> => page.evaluate(`document.querySelector('[data-task-id="${taskId}"]')?.closest(".task-group")?.dataset.testid ?? null`);
const waitForGroup = (page: Page, taskId: string, group: string) => waitUntil(`${taskId} in ${group}`, async () => (await groupOfCard(page, taskId)) === `task-group-${group}`);
const clickIn = (page: Page, selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const dialogItems = (page: Page): Promise<string[]> => page.evaluate(`[...document.querySelectorAll('[data-testid="confirm-dialog"] li')].map((item) => item.textContent)`);
const pressButton = (page: Page, label: string) => page.evaluate(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
const shownNotifications = (page: Page): Promise<Array<{ title: string; body: string }>> => page.evaluate(`(window.__shown ?? []).map(({ title, body }) => ({ title, body }))`);

async function shootTall(page: Page, name: string): Promise<void> {
  await page.resize(TALL_VIEWPORT.width, TALL_VIEWPORT.height, "light");
  await page.shoot(name);
  await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
}

async function checkNow(page: Page): Promise<void> {
  await page.click("tab-prs");
  await pressButton(page, "Check PRs now");
  await sleep(4_000);
  await page.click("tab-tasks");
}

async function checkBoard(page: Page, check: Check): Promise<void> {
  await page.click("tab-tasks");
  await waitForGroup(page, "map", "setup");
  await waitForGroup(page, "outside", "pull-request");
  const cards = JSON.stringify(await page.evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid="task-item"]')].map((card) => [card.dataset.taskId, [card.closest(".task-group").dataset.testid.replace("task-group-", ""), card.querySelector('[data-testid="task-status-line"]').textContent, card.querySelector('[data-testid="pr-chip"]')?.textContent ?? ""]]))`), null, 1);
  const groups = Object.fromEntries(await Promise.all(["map", "refused", "failing", "outside", "feature", "pending", "question"].map(async (id) => [id, (await groupOfCard(page, id))?.replace("task-group-", "")])));
  const expected = { map: "setup", refused: "setup", failing: "pull-request", outside: "pull-request", feature: "pull-request", pending: "waiting-merge", question: "decide" };
  check("1, 2, 3. the board of the real app puts each task in its group, a feature's own task included", JSON.stringify(groups) === JSON.stringify(expected), cards);
  const mapCard = String(await page.evaluate(`document.querySelector('[data-task-id="map"]').textContent`));
  check("1. the setup card says how many things to do, without labels, and links the pull request", mapCard.includes("Có 2 việc cần bạn làm trước khi merge.") && !mapCard.includes("[before-merge]") && mapCard.includes("PR #1"), mapCard);
  await shootTall(page, "1-2-board");
}

async function checkHeader(page: Page, check: Check): Promise<void> {
  const expected = TASKS_NEEDING_YOU.length + 1;
  const counts: string[] = [];
  for (const tab of TABS) {
    await page.click(`tab-${tab}`);
    await sleep(150);
    counts.push((await page.text("needs-you-count")) ?? "missing");
    if (tab === "workers") await page.shoot("5-header-count");
  }
  check("5. the header shows what needs you on every tab: the tasks, and the pull request with no task", counts.every((count) => count === `${expected} things need you`), counts.join(" | "));
  await page.click("tab-tasks");
}

async function dragToFinished(page: Page, taskId: string): Promise<void> {
  await page.send("Input.setInterceptDrags", { enabled: true });
  await page.evaluate(`document.querySelector('[data-task-id="${taskId}"]').scrollIntoView({ block: "center" })`);
  const from = await page.centerOf(`[data-task-id="${taskId}"] strong`);
  const eventsBefore = page.events.length;
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", buttons: 1, clickCount: 1 });
  for (const offset of [4, 8, 16]) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + offset, y: from.y + offset, button: "left", buttons: 1 });
  const started = await waitUntil("the drag to start", async () => page.events.slice(eventsBefore).find((event) => event.method === "Input.dragIntercepted"));
  await waitUntil("Finished to accept the card", () => page.evaluate(`document.querySelector('[data-testid="task-column-finished"]').classList.contains("drop-target")`));
  const to = await page.centerOf('[data-testid="task-column-finished"]');
  for (const type of ["dragEnter", "dragOver", "drop"]) await page.send("Input.dispatchDragEvent", { type, ...to, data: started.params.data });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 });
  await page.send("Input.setInterceptDrags", { enabled: false });
}

async function checkDialog({ page, requests }: AppSession, check: Check): Promise<void> {
  const bodyBefore = pullRequestIn(shop, 1).body;
  const confirmations = () => requests.filter((request) => request.method === "confirmPullRequestSetup").length;
  const openings: Array<[string, () => Promise<void>]> = [
    ["dragging the card to Finished", () => dragToFinished(page, "map")],
    ["the button on the card", () => clickIn(page, '[data-task-id="map"] [data-testid="card-confirm-setup"]')],
  ];
  for (const [how, open] of openings) {
    await open();
    await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
    const items = await dialogItems(page);
    await sleep(DIALOG_ANIMATION_MS);
    if (how.startsWith("dragging")) await page.shoot("7-confirm-dialog");
    await page.click("confirm-cancel");
    await sleep(500);
    const isUnchanged = confirmations() === 0 && pullRequestIn(shop, 1).body === bodyBefore && (await groupOfCard(page, "map")) === "task-group-setup" && !(await page.exists("confirm-dialog"));
    check(`7. ${how} lists each setup`, items.length === 2 && items[0]?.includes("MAP_API_KEY") === true && items[1]?.includes("8443") === true, JSON.stringify(items));
    check(`7. ${how}, then Cancel, changes nothing`, isUnchanged, `requests sent=${confirmations()}`);
  }
}

async function checkRefusal(page: Page, check: Check): Promise<void> {
  await clickIn(page, '[data-task-id="refused"] [data-testid="card-confirm-setup"]');
  await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
  await page.click("confirm-ok");
  await waitUntil("the error", () => page.exists("error-banner"));
  await sleep(500);
  const error = await page.text("error-banner");
  check("10. GitHub refuses: the app shows the error and the card stays", error?.includes("HTTP 403") === true && (await groupOfCard(page, "refused")) === "task-group-setup", error ?? "");
  await page.shoot("10-refused-by-github");
  await pressButton(page, "Dismiss");
}

async function checkPullRequestsTab(page: Page, check: Check): Promise<void> {
  await page.click("tab-prs");
  await waitUntil("the pull requests", () => page.exists("delivery-reason"));
  const rows: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="delivery-waiting"] [data-testid="delivery-row"]')].map((row) => row.querySelector(".delivery-title").textContent + " → " + (row.querySelector('[data-testid="delivery-reason"]')?.innerText ?? "no reason").replace(/\\s+/g, " "))`);
  const failing = rows.find((row) => row.startsWith(FAILING)) ?? "";
  const personal = rows.find((row) => row.startsWith(PERSONAL)) ?? "";
  check("11. every open pull request says as text why it is not merged", rows.length === 7 && rows.every((row) => !row.endsWith("no reason")) && failing.includes("unit tests") && personal.includes("8443"), `\n${rows.join("\n")}`);
  await shootTall(page, "11-pull-requests-tab");
  await clickIn(page, `[data-testid="confirm-setup"][data-url="${urlOf(5)}"]`);
  await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
  const items = await dialogItems(page);
  await page.click("confirm-ok");
  await waitUntil("the box on GitHub", async () => pullRequestIn(shop, 5).body.includes(`- [x] ${OPEN_PORT}`));
  await waitUntil("the row to change", () => page.evaluate(`!document.querySelector('[data-testid="confirm-setup"][data-url="${urlOf(5)}"]')`));
  check("11. a pull request with no task is confirmed from its row", items.length === 1, `dialog listed ${JSON.stringify(items)}; box ticked on GitHub`);
  await page.click("tab-tasks");
}

async function checkConfirmFromCard(page: Page, check: Check): Promise<void> {
  await clickIn(page, '[data-task-id="map"]');
  await waitUntil("the task detail", () => page.exists("needs-you-pull-request"));
  const works = (await page.text("setup-todos")) ?? "";
  check("1. the task page names each work without labels", works.includes("MAP_API_KEY") && works.includes("cổng 8443") && !works.includes("[before-merge]"), works);
  await page.shoot("8-task-detail-setup");
  await clickIn(page, '[data-testid="task-detail"] [data-testid="confirm-setup"]');
  await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
  await page.click("confirm-ok");
  await waitForGroup(page, "map", "waiting-merge");
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  const isStillOpen = pullRequestIn(shop, 1).state === "OPEN";
  await checkNow(page);
  await waitUntil("the merge", async () => pullRequestIn(shop, 1).state === "MERGED");
  await waitForGroup(page, "map", "done");
  check("8. in the app: confirmed from the task, then merged at the next check and moved to Done", isStillOpen, `state=${pullRequestIn(shop, 1).state}`);
}

async function reloadCounting(page: Page): Promise<void> {
  await page.startReload();
  await waitUntil("the app after a reload", () => page.exists("needs-you-count"), 30_000);
  await sleep(1_500);
}

async function checkNotifications({ page, restartApp, openMain }: AppSession, check: Check): Promise<Page> {
  await page.runOnEveryNewDocument(COUNT_NOTIFICATIONS);
  await page.evaluate(`localStorage.removeItem("${ANNOUNCED}")`);
  await reloadCounting(page);
  const first = await shownNotifications(page);
  const savedKeys = await page.evaluate(`JSON.parse(localStorage.getItem("${ANNOUNCED}"))`);
  check("4. the first start after the update announces nothing that was already there", first.length === 0 && savedKeys.length > 0, `notifications=${first.length}, remembered=${savedKeys.length}`);

  changePullRequest(shop, 3, { body: bodyWithBoxes([SETUP_KEY]) });
  await checkNow(page);
  await waitForGroup(page, "pending", "setup");
  await checkNow(page);
  await waitUntil("the notification", async () => (await shownNotifications(page)).length > 0, ANNOUNCE_TIMEOUT_MS);
  const entered = await shownNotifications(page);
  check("4. a task that moves into Needs you is announced once, with its title and what to do", entered.length === 1 && entered[0]?.title.includes(PENDING) === true && entered[0].body.includes("MAP_API_KEY"), JSON.stringify(entered));

  const main = await openMain();
  await page.click("tab-workers");
  await main.evaluate(`require("electron").BrowserWindow.getAllWindows()[0].hide()`);
  await page.evaluate(`window.__shown[0].onclick()`);
  await waitUntil("the task to open", () => page.exists("task-detail"));
  const opened = await page.evaluate(`document.querySelector('[data-testid="task-detail"]').dataset.taskId`);
  const isVisible = await main.evaluate(`require("electron").BrowserWindow.getAllWindows()[0].isVisible()`);
  main.close();
  const afterClick = await shownNotifications(page);
  check("4. clicking it shows the window and opens that task, with no further notification", opened === "pending" && isVisible && afterClick.length === 1, `opened=${opened} window visible=${isVisible} notifications=${afterClick.length}`);

  await reloadCounting(page);
  const afterReload = await shownNotifications(page);
  const keysBefore: string = await page.evaluate(`localStorage.getItem("${ANNOUNCED}")`);
  const reopened = await restartApp();
  await waitUntil("the reopened app", () => reopened.exists("needs-you-count"), 30_000);
  await sleep(1_500);
  const keysAfter: string = await reopened.evaluate(`localStorage.getItem("${ANNOUNCED}")`);
  await reopened.runOnEveryNewDocument(COUNT_NOTIFICATIONS);
  await reloadCounting(reopened);
  const afterRestart = await shownNotifications(reopened);
  check("4. opening the app again announces nothing old", afterReload.length === 0 && afterRestart.length === 0 && keysBefore === keysAfter && keysBefore.includes("task:pending"), `after a reload=${afterReload.length}, after a restart=${afterRestart.length}, remembered list unchanged=${keysBefore === keysAfter}`);
  return reopened;
}

async function checkTray({ openMain }: AppSession, page: Page, shotsDir: string, check: Check): Promise<void> {
  const main = await openMain();
  await main.evaluate(RECORD_TRAY);
  await page.startReload();
  await waitUntil("the app after a reload", () => page.exists("needs-you-count"), 30_000);
  await waitUntil("the tray to be set", () => main.evaluate(`Boolean(globalThis.__tray.tooltip && globalThis.__tray.image)`));
  const { tooltip, image } = await main.evaluate(`globalThis.__tray`);
  main.close();
  const header = (await page.text("needs-you-count")) ?? "";
  const count = Number.parseInt(header, 10);
  writeFileSync(join(shotsDir, "5-tray-icon.png"), Buffer.from(image, "base64"));
  check("5. the tray icon carries the number and its tooltip says it", count > 0 && tooltip === `Agent Fleet: ${count} việc cần bạn`, `number=${count}, tooltip="${tooltip}", image 5-tray-icon.png (${Buffer.from(image, "base64").length} bytes)`);
}

export async function checkApp(check: Check, shotsDir: string): Promise<void> {
  mkdirSync(shotsDir, { recursive: true });
  await buildAppWhenOutdated();
  const projects = [{ id: SHOP, name: "shop" }, { id: WEB, name: "web" }];
  await withIsolatedApp({ name: "setup-gate", projects, createState, environment: { AGENT_FLEET_GH: FAKE_GH }, shotsDir, viewport: VIEWPORT }, async (session: AppSession) => {
    const { page } = session;
    await checkBoard(page, check);
    await checkHeader(page, check);
    await checkDialog(session, check);
    await checkRefusal(page, check);
    await checkPullRequestsTab(page, check);
    await checkConfirmFromCard(page, check);
    const reopened = await checkNotifications(session, check);
    await checkTray(session, reopened, shotsDir, check);
  });
}
