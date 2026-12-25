import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { CONTRAST_TOOLS, VISIBLE_TEXT_TOOLS } from "../lib/contrast.mjs";
import { createState, PROJECTS } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-hover-contrast-shots-")));
const VIEWPORT = { width: 1600, height: 950 };
const LIST = '[data-testid="task-list"]';
const FAILED_BADGE = `${LIST} .task-stage-failed`;
const FAILED_LABEL = "Failed";
const OLD_LIGHT_RED = "#be272d";
const DARK_RED = "#ff6b70";
const MIN_HOVERED_CONTRAST = 4.6;
const MIN_CONTRAST = 4.5;
const OUTSIDE_LIST = { x: 2, y: 2 };
const SETTLE_MS = 400;

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const formatRatio = (ratio) => `${ratio.toFixed(3)}:1`;
const toHex = (rgb) => `#${rgb.match(/\d+/g).slice(0, 3).map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;

async function movePointer(page, point) {
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await sleep(SETTLE_MS);
}

async function openLightTaskList(page) {
  await page.type("theme-select", "light");
  await page.click("tab-tasks");
  await waitUntil("the time filter", () => page.exists("time-filter"));
  await page.type("time-filter", "all");
  await page.click("task-layout-list");
  await waitUntil("the task list", () => page.exists("task-list-row"));
  await page.evaluate(`document.querySelector(${JSON.stringify(FAILED_BADGE)}).scrollIntoView({ block: "center" })`);
}

function readFailedBadge(page) {
  return page.evaluate(`(() => {
    ${CONTRAST_TOOLS}
    const badge = document.querySelector(${JSON.stringify(FAILED_BADGE)});
    const row = badge.closest("tr");
    return { label: badge.textContent.trim(), isHovered: row.matches(":hover"), color: getComputedStyle(badge).color, row: getComputedStyle(row).backgroundColor, ratio: contrastOf(badge) };
  })()`);
}

function measureHoveredBadge(page, shotName) {
  return waitUntil("the pointer to rest on the Failed row", async () => {
    await movePointer(page, await page.centerOf(FAILED_BADGE));
    if (shotName) await page.shoot(shotName);
    const badge = await readFailedBadge(page);
    return badge.isHovered && badge;
  });
}

const describeBadge = ({ label, color, row, ratio }) => `"${label}" ${toHex(color)} on row ${toHex(row)} measures ${formatRatio(ratio)}`;

async function checkHoveredRow(page) {
  const current = await measureHoveredBadge(page, "1-light-pointer-on-failed-row");
  check(`1 light, pointer on the row: "${FAILED_LABEL}" reaches ${MIN_HOVERED_CONTRAST}:1`, current.label === FAILED_LABEL && current.ratio >= MIN_HOVERED_CONTRAST, describeBadge(current));

  await page.evaluate(`document.documentElement.style.setProperty("--failed", "${OLD_LIGHT_RED}")`);
  const old = await measureHoveredBadge(page);
  await page.evaluate(`document.documentElement.style.removeProperty("--failed")`);
  check(`1 the old red ${OLD_LIGHT_RED} on the same row stays below ${MIN_HOVERED_CONTRAST}:1`, toHex(old.color) === OLD_LIGHT_RED && old.ratio < MIN_HOVERED_CONTRAST, describeBadge(old));
}

function readListContrast(page) {
  return page.evaluate(`(() => {
    ${VISIBLE_TEXT_TOOLS}
    ${CONTRAST_TOOLS}
    const list = document.querySelector(${JSON.stringify(LIST)});
    const isEnabled = (element) => !element.closest(":disabled");
    const measured = textNodesOf(list).filter((node) => isEnabled(node.parentElement)).map((node) => ({ text: node.data.trim().slice(0, 40), ratio: contrastOf(node.parentElement) }));
    for (const field of list.querySelectorAll("input, select, textarea")) {
      if (!isShown(field) || !isEnabled(field)) continue;
      measured.push({ text: "field " + (field.dataset.testid ?? field.type), ratio: contrastOf(field) });
      if (field.placeholder) measured.push({ text: "placeholder " + field.placeholder.slice(0, 30), ratio: contrastOf(field, "::placeholder") });
    }
    measured.sort((left, right) => left.ratio - right.ratio);
    return { isHovered: list.matches(":hover"), count: measured.length, lowest: measured.slice(0, 3) };
  })()`);
}

async function checkPointerOutside(page) {
  const { count, lowest } = await waitUntil("the pointer to rest outside the list", async () => {
    await movePointer(page, OUTSIDE_LIST);
    await page.shoot("2-light-pointer-outside");
    const list = await readListContrast(page);
    return !list.isHovered && list;
  });
  const isReadable = count > 0 && lowest[0].ratio >= MIN_CONTRAST;
  check(`2 light, pointer outside the list: every enabled text reaches ${MIN_CONTRAST}:1`, isReadable, `lowest of ${count} texts: ${lowest.map(({ text, ratio }) => `${formatRatio(ratio)} "${text}"`).join(", ")}`);
}

async function checkDarkRed(page) {
  await page.type("theme-select", "dark");
  await sleep(SETTLE_MS);
  await page.shoot("3-dark-list");
  const { label, color } = await readFailedBadge(page);
  check(`3 dark: "${FAILED_LABEL}" is still ${DARK_RED}`, label === FAILED_LABEL && toHex(color) === DARK_RED, `"${label}" is ${toHex(color)}`);
}

await buildAppWhenOutdated();
try {
  await withIsolatedApp({ name: "hover-contrast", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: VIEWPORT }, async ({ page }) => {
    await openLightTaskList(page);
    await checkHoveredRow(page);
    await checkPointerOutside(page);
    await checkDarkRed(page);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
