import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { createState, FAKE_SUMMARY, FILE_TITLE, LONG_OUTCOME, PASTED_SUMMARY, PASTED_TITLE, PROJECTS, REFUND_SUMMARY, SECRET_VALUE, WRITTEN_SUMMARY } from "./task-detail-samples.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-task-detail-shots-")));
const CALL_LOG = join(mkdtempSync(join(tmpdir(), "agent-fleet-fake-summary-")), "calls.jsonl");
const VIEWPORT = { width: 1600, height: 950 };
const WIDTHS = [1600, 1100];
const THEMES = ["light", "dark"];
const SCHEDULER_TICK_MS = 30_000;
const TICK_MARGIN_MS = 5_000;
const MIN_CONTRAST = 4.5;
const MAX_LINE_CHARACTERS = 90;
const MAX_ROW_LINES = 2;
const ESCAPE = 27;
const FILE_NAME = /[\w-]+\.(?:tsx?|m?js|json|css|md|ya?ml|py|sql|sh|env)\b/g;
const SHOWN_AS_NEEDS_INPUT = "needs-input-back";
const PERSON_BUTTONS = ["approve-task-button", "reject-task-button", "request-changes-button", "resume-task-button", "pass-task-button", "resubmit-task-button", "start-task-button"];
const OTHER_BUTTONS = ["hold-task-button", "archive-task-button", "unarchive-task-button", "reopen-task-button", "done-elsewhere-button", "delete-task-button"];

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const PAGE_TOOLS = `
  const detail = document.querySelector('[data-testid="task-detail"]');
  const isShown = (element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getClientRects().length > 0;
  const textNodesOf = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.data.trim() && isShown(walker.currentNode.parentElement)) nodes.push(walker.currentNode);
    return nodes;
  };
  const shownText = (root) => textNodesOf(root).map((node) => node.data).join(" ").replace(/\\s+/g, " ");
`;
const inDetail = (page, body) => page.evaluate(`(() => { ${PAGE_TOOLS} ${body} })()`);

async function openTask(page, taskId) {
  await page.evaluate(`document.querySelector('[data-testid="task-list-row"][data-task-id="${taskId}"] .link-button').click()`);
  await waitUntil(`the detail of ${taskId}`, () => page.evaluate(`document.querySelector('[data-testid="task-detail"]')?.dataset.taskId === "${taskId}" && Boolean(document.querySelector('[data-testid="task-documents-section"]'))`));
}

async function closeTask(page) {
  await page.press("Escape", ESCAPE);
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));
}

const shownTextOf = (page) => inDetail(page, `return shownText(detail);`);
const blockText = (page, testId) => inDetail(page, `const block = detail.querySelector('[data-testid="${testId}"]'); return block ? shownText(block) : null;`);
const openAll = (page) => page.evaluate(`for (const fold of document.querySelectorAll('[data-testid="task-detail"] details')) fold.open = true`);
const fileNamesIn = (text) => text.replace(/https?:\/\/\S+/g, "").match(FILE_NAME) ?? [];

function callsFor(title) {
  if (!existsSync(CALL_LOG)) return [];
  return readFileSync(CALL_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((call) => call.kind === "description" && call.title === title);
}

const storedTask = async (daemon, taskId) => (await daemon("listTasks")).find((task) => task.id === taskId);

function editOf(task, changes) {
  const { title, description, goal, acceptance, mode, priority, risk, dependsOn, targetBranch, parentId, integrationBranch } = task;
  return { taskId: task.id, draft: { title, description, goal, acceptance, mode, priority, risk, dependsOn, targetBranch, parentId, integrationBranch, ...changes } };
}

async function checkLongBrief({ page, daemon }) {
  await openTask(page, "long-brief");
  await page.shoot("1-long-brief-just-opened");
  const view = await inDetail(
    page,
    `const body = detail.querySelector(".task-modal-body");
     const frame = body.getBoundingClientRect();
     const inFrame = (element, box) => { const own = element.getBoundingClientRect(); return own.height > 0 && own.top >= box.top - 1 && own.bottom <= box.bottom + 1 && own.bottom <= innerHeight; };
     const parts = Object.fromEntries(["task-summary", "task-progress"].map((id) => [id, inFrame(detail.querySelector('[data-testid="' + id + '"]'), frame)]));
     return { parts, badge: inFrame(detail.querySelector(".task-modal-head .badge"), detail.getBoundingClientRect()), badgeText: detail.querySelector(".task-modal-head .badge").textContent, scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, height: body.clientHeight, isBriefOpen: detail.querySelector('[data-testid="task-brief"]').open };`,
  );
  const summary = await blockText(page, "task-summary");
  check("1 at 1600x950 the summary, the status and the progress are in the window without scrolling", view.scrollTop === 0 && view.badge && Object.values(view.parts).every(Boolean), `status "${view.badgeText}", scrollTop ${view.scrollTop}, body ${view.height} of ${view.scrollHeight} px, ${JSON.stringify(view.parts)}`);
  check("1 the summary is the line written in the task", summary === `What this does ${WRITTEN_SUMMARY}`, summary);
  check("1 the full brief starts closed", view.isBriefOpen === false && !(await shownTextOf(page)).includes("DeliveryPicker"));
  await page.evaluate(`document.querySelector('[data-testid="task-brief"] > summary').click()`);
  await sleep(200);
  await page.evaluate(`document.querySelector('[data-testid="task-brief"]').scrollIntoView({ block: "start" })`);
  await page.shoot("1-full-brief-open");
  const { description } = await storedTask(daemon, "long-brief");
  const shown = await inDetail(page, `const brief = detail.querySelector('[data-testid="task-description"]'); const copy = brief.cloneNode(true); for (const item of copy.querySelectorAll("li.ordered")) item.prepend(item.dataset.marker + " "); return { isShown: isShown(brief), text: copy.textContent, headings: [...brief.querySelectorAll("h3, h4, h5")].map((heading) => heading.textContent), code: brief.querySelector("pre")?.textContent };`);
  const plain = (text) => text.replace(/^```$/gm, "").replace(/^\s*- /gm, "").replace(/\*\*|`/g, "").replace(/\s+/g, "");
  check("1 the opened brief holds the whole description, without a lost word", shown.isShown && plain(shown.text) === plain(description), `${plain(shown.text).length} of ${plain(description).length} characters`);
  check("1 its label lines are headings, and a label in a code block is not", ["Tóm tắt:", "Ràng buộc:", "Hành vi:", "Done when:", "Kiểm chứng:"].every((label) => shown.headings.filter((heading) => heading === label).length === 1) && shown.code.includes("Done when:"), shown.headings.join(" | "));
  await closeTask(page);
}

async function checkWorkerTask({ page }) {
  await openTask(page, "worker-task");
  await waitUntil("the summary of the fake", async () => (await blockText(page, "task-summary"))?.includes(FAKE_SUMMARY));
  await page.shoot("2-worker-task-just-opened");
  const text = await shownTextOf(page);
  const summary = await blockText(page, "task-summary");
  check("2 a worker task with an English brief shows a Vietnamese summary first", summary === `What this does ${FAKE_SUMMARY}`, summary);
  check("2 nothing shown before a fold is opened names a file", fileNamesIn(text).length === 0, fileNamesIn(text).join(", ") || `${text.length} characters read`);
  await page.click("criterion");
  await page.evaluate(`document.querySelector('[data-testid="criterion"]').open = true`);
  const row = await blockText(page, "criterion-body");
  check("2 an opened criterion shows its original text, file names included", ["cart-summary.tsx", "compute-total.ts", "scripts/check-total.mjs"].every((name) => row.includes(name)), row);
  await openAll(page);
  const everything = await shownTextOf(page);
  const kept = ["src/pricing/discount.ts", "error TS2322", "Edit src/totals/compute-total.ts", "docs/receipt-sample.md", "Keep discount.ts as it is", "compute-total.test.ts passes"];
  check("2 the folds still hold the technical text", kept.every((part) => everything.includes(part)), kept.filter((part) => !everything.includes(part)).join(", ") || kept.join(" | "));
  await closeTask(page);
  const input = callsFor("Fix the blocking review of pull request #31")[0]?.input ?? "";
  check("3 a value of the linked env file does not reach the model", input.includes("[redacted]") && !input.includes(SECRET_VALUE) && !readFileSync(CALL_LOG, "utf8").includes(SECRET_VALUE), /The gateway.*/.exec(input)?.[0]);
}

async function checkFileNamesInTitles({ page }) {
  const hiddenTitle = "Fix rounding in (tệp) so refunds match (fake model fails)";
  await waitUntil("the failed call for the title with a file", () => callsFor(FILE_TITLE).length >= 1);
  await openTask(page, "title-names-file");
  await sleep(1_000);
  await page.shoot("2-title-names-a-file");
  const closed = await shownTextOf(page);
  const heading = await inDetail(page, `return detail.querySelector(".task-title").textContent;`);
  const summary = await blockText(page, "task-summary");
  check("2 a file name in the title is hidden in the heading and in the summary that falls back to it", heading === hiddenTitle && summary === `What this does ${hiddenTitle} · On hold` && fileNamesIn(closed).length === 0, `heading "${heading}", summary "${summary}", file names shown: ${fileNamesIn(closed).join(", ") || "none"}`);
  check("2 a file name in the title of a feature part is hidden", (await blockText(page, "task-subtasks")).includes("Round once in (tệp)"), await blockText(page, "task-subtasks"));
  await page.evaluate(`document.querySelector('[data-testid="task-detail"] .task-modal-head .full-text > summary').click()`);
  await page.shoot("2-title-full-text-open");
  const opened = await inDetail(page, `return shownText(detail.querySelector(".task-modal-head .full-text"));`);
  check("2 a click shows the original title", opened.includes(FILE_TITLE), opened);
  await closeTask(page);
  await openTask(page, "part-names-file");
  const part = await shownTextOf(page);
  const activity = await blockText(page, "task-activity");
  check("2 the feature link and the task it waits for name no file", fileNamesIn(part).length === 0 && !part.includes("src/") && activity === "After Fix rounding in (tệp) so ref…" && (await blockText(page, "task-parent")).includes(hiddenTitle), `${activity} | ${await blockText(page, "task-parent")}`);
  await closeTask(page);
}

async function checkPastedReview({ page }) {
  await openTask(page, "pasted-review");
  await waitUntil("the summary of the task with a pasted review", async () => (await blockText(page, "task-summary"))?.includes(REFUND_SUMMARY));
  await page.shoot("2-pasted-review");
  const text = await shownTextOf(page);
  check("2 a Summary line in a pasted review is not the task's summary; the model writes one", !text.includes(PASTED_SUMMARY) && !text.includes("Verdict") && callsFor(PASTED_TITLE).length === 1, `${await blockText(page, "task-summary")} | calls ${callsFor(PASTED_TITLE).length}`);
  check("2 its page names no file", fileNamesIn(text).length === 0, `${text.length} characters read`);
  await openAll(page);
  const brief = await inDetail(page, `const own = detail.querySelector('[data-testid="task-description"]'); return { text: shownText(own), headings: [...own.querySelectorAll("h3, h4, h5")].map((heading) => heading.textContent) };`);
  check("2 the full brief keeps the pasted review, and its labels are not headings of the task", brief.text.includes(PASTED_SUMMARY) && brief.text.includes("Verdict: blocking") && brief.headings.includes("Done when:") && !brief.headings.some((heading) => /^(?:Summary|Kiểm chứng)/.test(heading)), brief.headings.join(" | "));
  await closeTask(page);
}

async function checkFailingModel({ page }) {
  const title = "Gửi lại hoá đơn cho khách (fake model fails)";
  await waitUntil("the first failed call", () => callsFor(title).length === 1);
  await openTask(page, "model-fails");
  await waitUntil("the call after opening", () => callsFor(title).length === 2);
  await sleep(1_000);
  await page.shoot("4-model-fails");
  const summary = await blockText(page, "task-summary");
  const text = await shownTextOf(page);
  check("4 when the model fails the page opens with the title and the status", summary === `What this does ${title} · Failed`, summary);
  check("4 it shows no technical text", fileNamesIn(text).length === 0 && !/ECONN|sendReceipt|10\.0\.0\.5/.test(text), text.slice(0, 260));
  await closeTask(page);
  await openTask(page, "model-names-file");
  const refused = await blockText(page, "task-summary");
  check("4 a summary that names a file is refused, and the page shows the title and the status", callsFor("Tính đúng tổng tiền").length >= 1 && refused === "What this does Tính đúng tổng tiền · On hold", refused);
  await closeTask(page);
}

async function checkWrittenOnce({ page, daemon, restartDaemon }) {
  const title = "Giỏ hàng tính sai";
  await waitUntil("the first summary", async () => (await storedTask(daemon, "edited")).descriptionSummary);
  for (let round = 0; round < 2; round++) {
    await openTask(page, "edited");
    await closeTask(page);
  }
  await page.click("refresh-button");
  await sleep(500);
  const beforeRestart = callsFor(title).length;
  await restartDaemon();
  await openTask(page, "edited");
  await sleep(1_500);
  const afterRestart = callsFor(title).length;
  const shown = await blockText(page, "task-summary");
  await closeTask(page);
  check("3 one call after opening twice, Refresh and a daemon restart", beforeRestart === 1 && afterRestart === 1 && shown.includes(FAKE_SUMMARY), `calls ${beforeRestart} before the restart, ${afterRestart} after it`);

  await daemon("updateTask", editOf(await storedTask(daemon, "edited"), { title: "Giỏ hàng tính sai tiền" }));
  await sleep(1_500);
  const afterTitle = callsFor(title).length + callsFor("Giỏ hàng tính sai tiền").length;
  check("3 a new title alone does not call again", afterTitle === 1 && (await storedTask(daemon, "edited")).descriptionSummary === FAKE_SUMMARY, `calls ${afterTitle}`);

  await openTask(page, "edited");
  await daemon("updateTask", editOf(await storedTask(daemon, "edited"), { description: "Fix the refund total in refund.ts." }));
  await waitUntil("the new summary on the open page", async () => (await blockText(page, "task-summary"))?.includes(REFUND_SUMMARY));
  await sleep(1_000);
  const afterDescription = callsFor(title).length + callsFor("Giỏ hàng tính sai tiền").length;
  check("3 a changed description is summarized once more, and the open page follows", afterDescription === 2, `calls ${afterDescription}; ${await blockText(page, "task-summary")}`);
  await closeTask(page);
}

async function checkEditWhileSlow({ daemon }) {
  const title = "Giỏ hàng tính chậm";
  await daemon("updateTask", editOf(await storedTask(daemon, "edited-while-slow"), { description: "Fix the cart total; answer slowly." }));
  await waitUntil("the slow call", () => callsFor(title).length === 1);
  await daemon("updateTask", editOf(await storedTask(daemon, "edited-while-slow"), { description: "Fix the refund total." }));
  const seen = new Set();
  await waitUntil("the summary of the new text", async () => {
    const { descriptionSummary } = await storedTask(daemon, "edited-while-slow");
    seen.add(descriptionSummary);
    return descriptionSummary === REFUND_SUMMARY;
  });
  check("3 a reply to the old text is not saved after an edit", callsFor(title).length === 2 && !seen.has(FAKE_SUMMARY), `calls ${callsFor(title).length}, saved: ${[...seen].join(" -> ")}`);
}

function readBoardPlaces(page) {
  return page.evaluate(`[...document.querySelectorAll('[data-testid="task-item"]')].map((card) => card.closest('[data-testid^="task-group-"]').dataset.testid + "/" + card.dataset.taskId)`);
}

async function checkFinishedTask({ page, daemon }) {
  const title = "Đổi giờ mở cửa";
  await page.click("task-layout-board");
  await waitUntil("the board", () => page.exists("task-group-toggle-archived"));
  await page.click("task-group-toggle-archived");
  const placesBefore = await readBoardPlaces(page);
  const before = await storedTask(daemon, "old-done");
  const callsBefore = callsFor(title).length;
  await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="old-done"]').click()`);
  await waitUntil("the summary of the finished task", async () => (await page.exists("task-detail")) && (await blockText(page, "task-summary"))?.includes(FAKE_SUMMARY));
  await page.shoot("5-finished-task-opened");
  await closeTask(page);
  const placesAfter = await readBoardPlaces(page);
  const after = await storedTask(daemon, "old-done");
  check("5 a finished task is summarized only when it is opened", callsBefore === 0 && callsFor(title).length === 1 && callsFor("Đổi địa chỉ").length === 0, `calls ${callsBefore} before opening, ${callsFor(title).length} after; a finished task nobody opened: ${callsFor("Đổi địa chỉ").length}`);
  check("5 opening it does not change its time or its place on the board", before.updatedAt === after.updatedAt && placesBefore.includes("task-group-archived/old-done") && placesBefore.join() === placesAfter.join(), `updatedAt ${before.updatedAt} -> ${after.updatedAt}, ${placesAfter.length} cards in the same order, still in Archived`);
  await page.click("task-layout-list");
  await waitUntil("the list", () => page.exists("task-list"));
}

async function checkNeedsYou({ page }) {
  const cases = [
    { id: "person-plan", text: "Approve the plan", buttons: ["approve-task-button", "reject-task-button", "request-changes-button"] },
    { id: "person-stopped", text: "Chọn quy tắc giữ địa chỉ khách", buttons: ["resume-task-button", "pass-task-button"] },
    { id: "person-parked", text: "múi giờ nào", buttons: ["start-task-button"] },
    { id: SHOWN_AS_NEEDS_INPUT, text: "múi giờ nào", buttons: ["resubmit-task-button"] },
  ];
  for (const { id, text, buttons } of cases) {
    await openTask(page, id);
    const block = await blockText(page, "task-needs-you");
    const found = await inDetail(page, `return [...detail.querySelectorAll('[data-testid="task-needs-you"] button')].map((button) => button.dataset.testid);`);
    check(`6 ${id} shows Needs you with the action and its buttons`, block?.startsWith("Needs you") && block.includes(text) && found.join() === buttons.join() && fileNamesIn(block).length === 0, `"${block?.slice(0, 130)}…", buttons ${found.join(", ")}`);
    if (id === "person-stopped") await page.shoot("6-needs-you");
    await closeTask(page);
  }
  for (const id of ["long-brief", "backlog-hold", "hold-start", "feature-parent", "done-archive"]) {
    await openTask(page, id);
    check(`6 ${id} does not show Needs you`, !(await page.exists("task-needs-you")), await blockText(page, "task-progress"));
    if (id === "long-brief") await page.shoot("6-running-task");
    await closeTask(page);
  }
}

async function checkCriteria({ page }) {
  await openTask(page, "long-brief");
  const read = () =>
    inDetail(
      page,
      `return [...detail.querySelectorAll('[data-testid="criterion"]')].map((row) => { const outcome = row.querySelector(".criterion-outcome"); return { mark: row.querySelector(".criterion-mark").textContent, text: outcome.textContent, lines: Math.round(outcome.getBoundingClientRect().height / parseFloat(getComputedStyle(outcome).lineHeight)), shown: shownText(row) }; });`,
    );
  await page.evaluate(`document.querySelector('[data-testid="task-acceptance"]').scrollIntoView({ block: "start" })`);
  await page.shoot("7-criteria-closed");
  const closed = await read();
  check("7 each mark is there: met, not met, not checked", closed.map((row) => row.mark).join() === "✓ Đạt,✕ Chưa đạt,○ Chưa kiểm,○ Chưa kiểm", closed.map((row) => row.mark).join(", "));
  check("7 a closed row has at most two lines, and the long one is cut there", closed.every((row) => row.lines <= MAX_ROW_LINES) && closed[0].lines === MAX_ROW_LINES && closed[0].text === LONG_OUTCOME, closed.map((row) => row.lines).join(", "));
  check("7 a closed row shows no proof and no backtick", closed.every((row) => !/Bằng chứng|`|Script/.test(row.shown)));
  for (const index of [0, 1]) await page.evaluate(`document.querySelectorAll('[data-testid="criterion"] > summary')[${index}].click()`);
  await sleep(200);
  await page.evaluate(`document.querySelector('[data-testid="task-acceptance"]').scrollIntoView({ block: "start" })`);
  await page.shoot("7-criteria-open");
  const open = await read();
  check("7 a click shows the full text, how it is proven and the evidence", ["Cách chứng minh: Ảnh chụp bước thanh toán", "ngày 3 vẫn được chọn", LONG_OUTCOME].every((part) => open[0].shown.replace(/\s+/g, " ").includes(part)) && (await inDetail(page, `return detail.querySelectorAll('[data-testid="criterion-body"] img[src^="data:image/png"]').length;`)) === 1, open[0].shown.slice(-190));
  check("7 a failed rerun by Agent Fleet shows with its command", ["Agent Fleet chạy lại: lỗi", "node scripts/check-fee.mjs", "FAIL fee 25000"].every((part) => open[1].shown.includes(part)), open[1].shown.slice(-120));
  await closeTask(page);
}

const MEASURE = `
  const parse = (color) => {
    const numbers = color.match(/-?[\\d.]+(?:e-?\\d+)?/g).map(Number);
    const scale = color.startsWith("color(") ? 255 : 1;
    return { rgb: numbers.slice(0, 3).map((value) => value * scale), alpha: numbers[3] ?? 1 };
  };
  const over = (top, bottom) => bottom.map((value, index) => top.rgb[index] * top.alpha + value * (1 - top.alpha));
  const backgroundOf = (element) => {
    const layers = [];
    for (let current = element; current; current = current.parentElement) {
      const layer = parse(getComputedStyle(current).backgroundColor);
      layers.unshift(layer);
      if (layer.alpha === 1) break;
    }
    return layers.reduce((below, layer) => over(layer, below), [255, 255, 255]);
  };
  const luminance = (rgb) => { const [r, g, b] = rgb.map((value) => { const share = value / 255; return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrastOf = (element, pseudo) => {
    const background = backgroundOf(element);
    const [high, low] = [luminance(over(parse(getComputedStyle(element, pseudo).color), background)), luminance(background)].sort((left, right) => right - left);
    return (high + 0.05) / (low + 0.05);
  };
  const texts = textNodesOf(detail).filter((node) => !node.parentElement.closest(":disabled"));
  const measured = texts.map((node) => ({ text: node.data.trim().slice(0, 40), ratio: contrastOf(node.parentElement) }));
  for (const field of detail.querySelectorAll("textarea")) if (isShown(field)) measured.push({ text: "placeholder: " + field.placeholder.slice(0, 25), ratio: contrastOf(field, "::placeholder") });
  measured.sort((left, right) => left.ratio - right.ratio);
  const noteRatio = Math.min(...texts.filter((node) => node.parentElement.closest(".muted")).map((node) => contrastOf(node.parentElement)));
  const mainRatio = contrastOf(detail.querySelector(".task-summary-text"));
  const frame = detail.getBoundingClientRect();
  const body = detail.querySelector(".task-modal-body");
  const spilling = [...detail.querySelectorAll("*")].filter((element) => isShown(element) && (element.getBoundingClientRect().right > frame.right + 1 || element.getBoundingClientRect().left < frame.left - 1)).map((element) => element.className || element.tagName);
  if (body.scrollWidth > body.clientWidth) spilling.push("the body scrolls sideways");
  let longestLine = 0;
  for (const block of detail.querySelectorAll("p, .criterion-outcome, .task-modal-body li")) {
    if (!isShown(block) || block.textContent.length < 100 || block.querySelector("p, li, button")) continue;
    const lines = new Map();
    for (const node of textNodesOf(block)) for (let index = 0; index < node.length; index++) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const line = Math.round(range.getBoundingClientRect().bottom / 12);
      lines.set(line, (lines.get(line) ?? 0) + 1);
    }
    longestLine = Math.max(longestLine, ...lines.values());
  }
  return { worst: measured.slice(0, 3).map((entry) => entry.ratio.toFixed(2) + ' "' + entry.text + '"'), lowest: measured[0].ratio, count: measured.length, noteRatio, mainRatio, spilling: [...new Set(spilling)], longestLine };
`;

async function checkReadable({ page }) {
  const pages = ["person-stopped", "person-plan", "worker-task", "title-names-file", "long-brief", "done-reopen", "rejected", "not-needed", "feature-parent"];
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      await page.resize(width, VIEWPORT.height, theme);
      const measured = [];
      for (const id of pages) {
        await openTask(page, id);
        if (id === "person-stopped") await page.shoot(`8-${width}-${theme}`);
        measured.push({ id, ...(await inDetail(page, MEASURE)) });
        await openAll(page);
        await sleep(100);
        if (id === "long-brief") await page.shoot(`8-${width}-${theme}-all-open`);
        measured.push({ id: `${id} (all open)`, ...(await inDetail(page, MEASURE)) });
        await closeTask(page);
      }
      const lowest = measured.reduce((worst, entry) => (entry.lowest < worst.lowest ? entry : worst));
      const main = Math.min(...measured.map((entry) => entry.mainRatio));
      const notes = Math.min(...measured.map((entry) => entry.noteRatio));
      check(`8 ${width} px, ${theme}: every text reaches ${MIN_CONTRAST}:1`, lowest.lowest >= MIN_CONTRAST, `main text ${main.toFixed(2)}:1, notes ${notes.toFixed(2)}:1, lowest of ${measured.reduce((sum, entry) => sum + entry.count, 0)} texts ${lowest.worst.join(", ")} on ${lowest.id}`);
      const spilling = measured.filter((entry) => entry.spilling.length > 0).map((entry) => `${entry.id}: ${entry.spilling.join(", ")}`);
      const longest = Math.max(...measured.map((entry) => entry.longestLine));
      check(`8 ${width} px, ${theme}: nothing spills sideways and lines stay readable`, spilling.length === 0 && longest <= MAX_LINE_CHARACTERS, spilling.join("; ") || `longest line ${longest} characters`);
    }
  }
  await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
}

const CLICKS = [
  { id: SHOWN_AS_NEEDS_INPUT, buttons: ["resubmit-task-button", "done-elsewhere-button", "delete-task-button"], click: "resubmit-task-button", method: "resubmitTask" },
  { id: "plan-approve", buttons: ["approve-task-button", "reject-task-button", "request-changes-button", "done-elsewhere-button"], click: "approve-task-button", method: "approveTask" },
  { id: "plan-reject", click: "reject-task-button", method: "rejectTask" },
  { id: "plan-changes", click: "request-changes-button", input: "task-changes-input", method: "requestTaskChanges" },
  { id: "review-approve", buttons: ["approve-task-button", "reject-task-button", "done-elsewhere-button"], click: "approve-task-button", method: "approveTask" },
  { id: "failed-resume", buttons: ["resume-task-button", "pass-task-button", "done-elsewhere-button", "delete-task-button"], click: "resume-task-button", method: "startTasks" },
  { id: "failed-answer", click: "resume-task-button", input: "task-answer-input", method: "answerTask" },
  { id: "failed-pass", click: "pass-task-button", isConfirmed: true, method: "passTask" },
  { id: "failed-no-steps", buttons: ["resume-task-button", "done-elsewhere-button", "delete-task-button"], click: "resume-task-button", method: "startTasks" },
  { id: "hold-start", buttons: ["start-task-button", "done-elsewhere-button", "delete-task-button"], click: "start-task-button", method: "startTasks" },
  { id: "backlog-hold", buttons: ["hold-task-button", "done-elsewhere-button", "delete-task-button"], click: "hold-task-button", method: "holdTasks" },
  { id: "backlog-delete", click: "delete-task-button", isConfirmed: true, method: "deleteTask" },
  { id: "done-archive", buttons: ["archive-task-button", "delete-task-button"], click: "archive-task-button", method: "archiveTasks" },
  { id: "done-unarchive", buttons: ["unarchive-task-button", "delete-task-button"], click: "unarchive-task-button", method: "unarchiveTasks" },
  { id: "done-reopen", buttons: ["reopen-task-button", "archive-task-button", "delete-task-button"], click: "reopen-task-button", input: "task-reopen-input", method: "reopenTask" },
];
const ONLY_BUTTONS = [
  { id: "long-brief", buttons: [] },
  { id: "rejected", buttons: ["done-elsewhere-button", "delete-task-button"] },
  { id: "not-needed", buttons: ["delete-task-button"] },
  { id: "feature-parent", buttons: ["resume-task-button", "pass-task-button", "done-elsewhere-button", "delete-task-button"] },
];

async function checkButtonSet(page, id, buttons) {
  const known = JSON.stringify([...PERSON_BUTTONS, ...OTHER_BUTTONS]);
  const found = await inDetail(page, `return [...detail.querySelectorAll("button")].filter(isShown).map((button) => button.dataset.testid).filter((name) => ${known}.includes(name));`);
  check(`9 ${id} has each of its buttons once, and no other`, [...found].sort().join() === [...buttons].sort().join(), found.join(", ") || "no button, as before");
}

function describeAnswer({ ok, error }) {
  return ok ? "the daemon answered ok" : `the daemon refused it in this sample state: ${error.split("\n")[0]}`;
}

async function clickAndReadRequest({ page, requests }, { id, click, input, isConfirmed, method }) {
  const start = requests.length;
  if (input) {
    await page.type(input, "Câu trả lời mẫu");
    await waitUntil(`${click} to accept a click`, () => page.evaluate(`!document.querySelector('[data-testid="${click}"]').disabled`));
  }
  await page.click(click);
  if (isConfirmed) {
    await waitUntil("the confirmation", () => page.exists("confirm-ok"));
    await page.click("confirm-ok");
  }
  const request = await waitUntil(`${method} for ${id}`, () => requests.slice(start).find((candidate) => candidate.method === method && candidate.ok !== null));
  const target = request.params.taskId ?? request.params.taskIds?.join();
  const isNoteSent = !input || request.params.note === "Câu trả lời mẫu";
  check(`9 ${click} on ${id} sends ${method}`, target === id && isNoteSent, `${JSON.stringify(request.params)}, ${describeAnswer(request)}`);
}

async function checkButtons(app) {
  const { page, requests } = app;
  for (const { id, buttons } of ONLY_BUTTONS) {
    await openTask(page, id);
    await checkButtonSet(page, id, buttons);
    await closeTask(page);
  }
  for (const entry of CLICKS) {
    await openTask(page, entry.id);
    if (entry.buttons) await checkButtonSet(page, entry.id, entry.buttons);
    await clickAndReadRequest(app, entry);
    await sleep(200);
    if (await page.exists("task-detail")) await closeTask(page);
  }
  await openTask(page, "backlog-elsewhere");
  await page.click("done-elsewhere-button");
  await waitUntil("the form", () => page.exists("done-elsewhere-form"));
  await page.type("done-elsewhere-kind", "commit");
  await page.type("done-elsewhere-input", "abc1234");
  await waitUntil("the form to accept a click", () => page.evaluate(`!document.querySelector('[data-testid="done-elsewhere-submit"]').disabled`));
  await page.click("done-elsewhere-submit");
  const request = await waitUntil("closeTaskDoneElsewhere", () => requests.find((candidate) => candidate.method === "closeTaskDoneElsewhere" && candidate.ok !== null));
  check("9 done-elsewhere-button on backlog-elsewhere opens the form, which sends closeTaskDoneElsewhere", request.params.taskId === "backlog-elsewhere" && request.params.commit === "abc1234", `${JSON.stringify(request.params)}, ${describeAnswer(request)}`);
  await page.press("Escape", ESCAPE);
  await waitUntil("the form to close", async () => !(await page.exists("done-elsewhere-form")));
  await closeTask(page);
}

async function checkSections({ page, requests }) {
  await openTask(page, "long-brief");
  const sections = {
    "task-issue": "#52",
    "task-questions": "Ngày lễ có giao không?",
    "task-person-todos": "In thử một phiếu",
    "task-user-test": "chọn một ngày giao",
    "task-acceptance-commands": "node scripts/check-fee.mjs",
    "task-decisions": "You: Giữ ngày giao cũ trong delivery.json",
    "task-meta": "workflow chosen by risk",
    "task-budget": "2/8 · 5 agent runs · $1.50",
    "review-summary": "The fee changed in src/fee.ts",
    "passed-steps": "Plan approved",
    "task-goal": "Unit tests in delivery.test.ts pass",
    "task-agents": "goal loop",
    "task-documents": "Tóm tắt",
    "open-document-file": "Open file",
  };
  const texts = Object.fromEntries(await Promise.all(Object.keys(sections).map(async (id) => [id, await page.text(id)])));
  const missing = Object.entries(sections).filter(([id, part]) => !texts[id]?.includes(part)).map(([id]) => `${id}: ${texts[id]}`);
  const technical = await page.text("task-technical");
  check("9 every section of the page is still there with its content", missing.length === 0 && technical.includes("Review verdict: blocking") && technical.includes("Order of work"), missing.join("; ") || Object.keys(sections).join(", "));
  const folds = await inDetail(page, `return [...detail.querySelectorAll(".detail-section")].map((fold) => ({ title: fold.querySelector("summary").textContent, isOpen: fold.open }));`);
  check("9 the long sections are folded, with a heading and a count", folds.length === 5 && folds.every((fold) => !fold.isOpen) && ["Decisions (1)", "Agents on this task (2)", "Documents (3)"].every((title) => folds.some((fold) => fold.title === title)), folds.map((fold) => fold.title).join(" | "));
  await openAll(page);
  await page.click("document-tab-plan");
  await waitUntil("the plan", async () => (await page.text("task-document-plan"))?.includes("Sửa src/delivery/picker.tsx"));
  check("9 a document tab shows its document", true, await page.text("task-document-plan"));
  await page.click("task-run");
  const run = await waitUntil("getRunEvents", () => requests.find((candidate) => candidate.method === "getRunEvents" && candidate.ok !== null));
  await waitUntil("the run", () => page.exists("run-detail"));
  check("9 a click on an agent opens its run", run.params.runId === "run-plan", JSON.stringify(run.params));
  await page.evaluate(`[...document.querySelectorAll('[data-testid="run-detail"] button')].find((button) => button.textContent.trim() === "Close").click()`);
  if (await page.exists("task-detail")) await closeTask(page);

  await openTask(page, "done-reopen");
  const links = await inDetail(page, `return [...detail.querySelectorAll('[data-testid="task-pull-requests"] a, [data-testid="task-landings"] a')].map((link) => link.href);`);
  check("9 a landed task links its pull request in Progress and in Landing", links.length === 2 && links.every((href) => href === "https://example.invalid/sample-shop/pull/12") && (await page.text("task-landings")).includes("feat/sample-12"), links.join(", "));
  await closeTask(page);
  await openTask(page, "not-needed");
  check("9 a task no longer needed says who closed it, and shows no failure", (await page.text("task-closure")).includes("Closed by Agent Fleet") && !(await shownTextOf(page)).includes("raw") && !(await page.evaluate(`Boolean(document.querySelector('[data-testid="task-detail"] .failure, [data-testid="failure-summary"]'))`)), await blockText(page, "task-closure"));
  await closeTask(page);
  await openTask(page, "feature-parent");
  const parts = await page.text("task-subtasks");
  await page.evaluate(`document.querySelector('[data-testid="task-subtasks"] .feature-part').click()`);
  const selected = () => page.evaluate(`document.querySelector('[data-testid="task-detail"]').dataset.taskId`);
  await waitUntil("the part", async () => (await selected()) === "feature-part");
  const parent = await page.text("task-parent");
  await page.evaluate(`document.querySelector('[data-testid="task-parent"] .link').click()`);
  await waitUntil("the parent", async () => (await selected()) === "feature-parent");
  check("9 a feature links its parts, and a part links its feature", parts.includes("0/1 merged") && parts.includes("Địa chỉ quốc tế") && parent.includes("Đơn hàng quốc tế"), `${parts.slice(0, 60)}… | ${parent}`);
  await closeTask(page);
}

function checkGuide() {
  const guide = readFileSync(join(ROOT, "skills", "af-fleet-task", "SKILL.md"), "utf8");
  const rule = guide.split("\n").find((line) => line.includes("`Tóm tắt:`") && /first line/i.test(line)) ?? "";
  check("10 the guide asks for a first line Tóm tắt: with one to three plain sentences", /one to three/.test(rule) && /no file name/.test(rule), rule.trim());
  const examples = [...guide.matchAll(/^Description:\r?\n\s*(.*)$/gm)].map((match) => match[1].trim());
  check("10 the description of both examples starts with that line", examples.length === 2 && examples.every((line) => /^Tóm tắt: \S/.test(line)), examples.join(" | "));
}

async function checkNoTimerRetry(startedAt) {
  const title = "Gửi lại hoá đơn cho khách (fake model fails)";
  const before = callsFor(title).length;
  await sleep(Math.max(SCHEDULER_TICK_MS + TICK_MARGIN_MS - (Date.now() - startedAt), 0));
  check("4 the scheduler does not call a failing model again", callsFor(title).length === before, `calls ${before}, and ${callsFor(title).length} after ${Math.round((Date.now() - startedAt) / 1000)} s`);
}

checkGuide();
await buildAppWhenOutdated();
const options = {
  name: "task-detail",
  projects: PROJECTS,
  createState,
  shotsDir: SHOTS,
  viewport: VIEWPORT,
  environment: { AGENT_FLEET_CLAUDE: join(import.meta.dirname, "fake-summarizer.mjs"), AGENT_FLEET_FAKE_SUMMARY_LOG: CALL_LOG },
  changeTask: (task) => (task.id === SHOWN_AS_NEEDS_INPUT ? { ...task, stage: "needs-input" } : task),
};
try {
  await withIsolatedApp(options, async (app) => {
    const { page } = app;
    await page.click("tab-tasks");
    await waitUntil("the layout switch", () => page.exists("task-layout-list"));
    await page.click("task-layout-list");
    await waitUntil("the list", () => page.exists("task-list-row"));
    await checkFinishedTask(app);
    await checkLongBrief(app);
    await checkWorkerTask(app);
    await checkFileNamesInTitles(app);
    await checkPastedReview(app);
    await checkFailingModel(app);
    const modelFailedAt = Date.now();
    await checkNeedsYou(app);
    await checkCriteria(app);
    await checkReadable(app);
    await checkSections(app);
    await checkNoTimerRetry(modelFailedAt);
    await checkWrittenOnce(app);
    await checkEditWhileSlow(app);
    await checkButtons(app);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
