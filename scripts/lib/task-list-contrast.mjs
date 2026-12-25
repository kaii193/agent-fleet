import { sleep, waitUntil } from "./app-harness.mjs";
import { CONTRAST_TOOLS, VISIBLE_TEXT_TOOLS } from "./contrast.mjs";

export const LIST = '[data-testid="task-list"]';
export const FAILED_BADGE = `${LIST} .task-stage-failed`;
export const TICKED_ROW = `${LIST} tr.selected`;
export const TICKED_FAILED_BADGE = `${TICKED_ROW} .task-stage-failed`;
export const FAILED_LABEL = "Failed";
export const DARK_RED = "#ff6b70";
export const MIN_HOVERED_CONTRAST = 4.6;
export const MIN_CONTRAST = 4.5;
export const SETTLE_MS = 400;
const OUTSIDE_LIST = { x: 2, y: 2 };
const LOWEST_SHOWN = 3;

export const formatRatio = (ratio) => `${ratio.toFixed(3)}:1`;
export const toHex = (rgb) => `#${rgb.match(/\d+/g).slice(0, 3).map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;
export const describeBadge = ({ label, color, row, ratio }) => `"${label}" ${toHex(color)} on row ${toHex(row)} measures ${formatRatio(ratio)}`;
export const describeLowest = (texts) => `lowest of ${texts.length} texts: ${texts.slice(0, LOWEST_SHOWN).map(({ text, ratio }) => `${formatRatio(ratio)} "${text}"`).join(", ")}`;
export const areReadable = (texts) => texts.length > 0 && texts[0].ratio >= MIN_CONTRAST;

async function movePointer(page, point) {
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await sleep(SETTLE_MS);
}

export async function openLightTaskList(page) {
  await page.type("theme-select", "light");
  await page.click("tab-tasks");
  await waitUntil("the time filter", () => page.exists("time-filter"));
  await page.type("time-filter", "all");
  await page.click("task-layout-list");
  await waitUntil("the task list", () => page.exists("task-list-row"));
  await page.evaluate(`document.querySelector(${JSON.stringify(FAILED_BADGE)}).scrollIntoView({ block: "center" })`);
}

export function readBadge(page, badgeSelector) {
  return page.evaluate(`(() => {
    ${CONTRAST_TOOLS}
    const badge = document.querySelector(${JSON.stringify(badgeSelector)});
    const row = badge.closest("tr");
    return { label: badge.textContent.trim(), isHovered: row.matches(":hover"), color: getComputedStyle(badge).color, row: getComputedStyle(row).backgroundColor, ratio: contrastOf(badge) };
  })()`);
}

export function measureHoveredBadge(page, badgeSelector, shotName) {
  return waitUntil(`the pointer to rest on the row of ${badgeSelector}`, async () => {
    await movePointer(page, await page.centerOf(badgeSelector));
    if (shotName) await page.shoot(shotName);
    const badge = await readBadge(page, badgeSelector);
    return badge.isHovered && badge;
  });
}

export function restPointerOutsideList(page, shotName) {
  return waitUntil("the pointer to rest outside the list", async () => {
    await movePointer(page, OUTSIDE_LIST);
    if (shotName) await page.shoot(shotName);
    return page.evaluate(`!document.querySelector(${JSON.stringify(LIST)}).matches(":hover")`);
  });
}

export function readTextContrast(page, rootSelector) {
  return page.evaluate(`(() => {
    ${VISIBLE_TEXT_TOOLS}
    ${CONTRAST_TOOLS}
    const isEnabled = (element) => !element.closest(":disabled");
    const measured = [];
    for (const root of document.querySelectorAll(${JSON.stringify(rootSelector)})) {
      for (const { data, parentElement } of textNodesOf(root)) {
        if (isEnabled(parentElement)) measured.push({ text: data.trim().slice(0, 40), classes: [...parentElement.classList], ratio: contrastOf(parentElement) });
      }
      for (const field of root.querySelectorAll("input, select, textarea")) {
        if (!isShown(field) || !isEnabled(field)) continue;
        measured.push({ text: "field " + (field.dataset.testid ?? field.type), classes: [], ratio: contrastOf(field) });
        if (field.placeholder) measured.push({ text: "placeholder " + field.placeholder.slice(0, 30), classes: [], ratio: contrastOf(field, "::placeholder") });
      }
    }
    return measured.sort((left, right) => left.ratio - right.ratio);
  })()`);
}

async function clickRowCheckbox(page, badgeSelector, becomesTicked) {
  const row = `document.querySelector(${JSON.stringify(badgeSelector)}).closest("tr")`;
  await page.evaluate(`${row}.querySelector('[data-testid="task-list-select"]').click()`);
  await waitUntil("the row's tick to change", () => page.evaluate(`${row}.classList.contains("selected") === ${becomesTicked}`));
}

export const tickRowOf = (page, badgeSelector) => clickRowCheckbox(page, badgeSelector, true);
export const untickRowOf = (page, badgeSelector) => clickRowCheckbox(page, badgeSelector, false);
