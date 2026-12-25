import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { CONTRAST_TOOLS } from "../lib/contrast.mjs";
import {
  areReadable,
  DARK_RED,
  describeBadge,
  describeLowest,
  FAILED_BADGE,
  FAILED_LABEL,
  measureHoveredBadge,
  MIN_CONTRAST,
  MIN_HOVERED_CONTRAST,
  openLightTaskList,
  readBadge,
  readTextContrast,
  restPointerOutsideList,
  SETTLE_MS,
  TICKED_FAILED_BADGE,
  TICKED_ROW,
  tickRowOf,
  toHex,
} from "../lib/task-list-contrast.mjs";
import { createState, PROJECTS } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-selected-row-shots-")));
const VIEWPORT = { width: 1600, height: 950 };
const STAGES = ["on-hold", "backlog", "checking", "needs-input", "planning", "awaiting-approval", "developing", "reviewing", "landing", "done", "failed", "rejected", "not-needed"];
const PRIORITIES = ["P0", "P1", "P2", "P3"];
const RISKS = ["low", "medium", "high"];
const EXPECTED_CLASSES = [...STAGES.map((stage) => `task-stage-${stage}`), ...PRIORITIES.map((priority) => `priority-${priority}`), ...RISKS.map((risk) => `risk-${risk}`)];

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function setOldColours(page, areOld) {
  const change = areOld ? `setProperty("--tint-base", "transparent")` : `removeProperty("--tint-base")`;
  return page.evaluate(`document.querySelector(${JSON.stringify(TICKED_ROW)}).style.${change}`);
}

async function checkHoveredTickedRow(page) {
  await tickRowOf(page, FAILED_BADGE);
  const current = await measureHoveredBadge(page, TICKED_FAILED_BADGE, "1-light-pointer-on-ticked-failed-row");
  check(`1 light, ticked row, pointer on the row: "${FAILED_LABEL}" reaches ${MIN_HOVERED_CONTRAST}:1`, current.label === FAILED_LABEL && current.ratio >= MIN_HOVERED_CONTRAST, describeBadge(current));

  await setOldColours(page, true);
  const old = await measureHoveredBadge(page, TICKED_FAILED_BADGE, "1-light-old-colours");
  await setOldColours(page, false);
  check(`1 the old colours on the same row stay below ${MIN_HOVERED_CONTRAST}:1`, old.label === FAILED_LABEL && old.ratio < MIN_HOVERED_CONTRAST, describeBadge(old));
}

function readRowPair(page) {
  return page.evaluate(`(() => {
    ${CONTRAST_TOOLS}
    const ticked = document.querySelector(${JSON.stringify(TICKED_ROW)});
    const unticked = ticked.nextElementSibling;
    const read = (row) => ({ isTicked: row.classList.contains("selected"), cell: getComputedStyle(row.cells[0]).backgroundColor, shown: "rgb(" + backgroundOf(row.cells[0]).map(Math.round).join(", ") + ")" });
    const [top, bottom] = [ticked.getBoundingClientRect(), unticked.getBoundingClientRect()];
    return { ticked: read(ticked), unticked: read(unticked), clip: { x: top.x, y: top.y, width: top.width, height: bottom.bottom - top.y } };
  })()`);
}

async function checkTickedLooksDifferent(page) {
  await restPointerOutsideList(page);
  const { ticked, unticked, clip } = await readRowPair(page);
  await page.shoot("3-light-ticked-and-unticked-row", clip);
  const describe = ({ cell, shown }) => `cell ${cell}, shown as ${toHex(shown)}`;
  check("3 light: a ticked row and the unticked row below it have different backgrounds", ticked.isTicked && !unticked.isTicked && ticked.shown !== unticked.shown, `ticked ${describe(ticked)}; unticked ${describe(unticked)}`);
}

async function showEveryStageOnTickedRows({ page, daemon, sendToApp }) {
  await page.click("task-list-select-all");
  const tickedIds = await waitUntil("a ticked row for every stage", async () => {
    const ids = await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(TICKED_ROW)})].map((row) => row.dataset.taskId)`);
    return ids.length >= STAGES.length && ids;
  });
  const tasks = await daemon("listTasks");
  STAGES.forEach((stage, index) => {
    const task = tasks.find(({ id }) => id === tickedIds[index]);
    sendToApp({ notification: "task-updated", task: { ...task, stage, priority: PRIORITIES[index % PRIORITIES.length], risk: RISKS[index % RISKS.length] } });
  });
  await waitUntil("every stage on a ticked row", () => page.evaluate(`${JSON.stringify(STAGES)}.every((stage) => document.querySelector(${JSON.stringify(TICKED_ROW)} + " .task-stage-" + stage))`));
}

async function checkEveryTickedText(app) {
  const { page } = app;
  await showEveryStageOnTickedRows(app);
  await page.evaluate(`document.querySelector(${JSON.stringify(TICKED_ROW)}).scrollIntoView({ block: "center" })`);
  await restPointerOutsideList(page, "2-light-every-stage-ticked");
  const texts = await readTextContrast(page, TICKED_ROW);
  const measuredClasses = new Set(texts.flatMap(({ classes }) => classes));
  const missing = EXPECTED_CLASSES.filter((name) => !measuredClasses.has(name));
  check(`2 light, pointer outside the list: every enabled text on ticked rows reaches ${MIN_CONTRAST}:1`, areReadable(texts), describeLowest(texts));
  check(`2 all ${STAGES.length} stages, ${PRIORITIES.length} priorities and ${RISKS.length} risks were measured on ticked rows`, missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : "none missing");
}

async function checkDarkRed(page) {
  await page.type("theme-select", "dark");
  await sleep(SETTLE_MS);
  await page.shoot("5-dark-ticked-rows");
  const badge = await readBadge(page, TICKED_FAILED_BADGE);
  check(`5 dark: "${FAILED_LABEL}" is still ${DARK_RED}`, badge.label === FAILED_LABEL && toHex(badge.color) === DARK_RED, describeBadge(badge));
}

await buildAppWhenOutdated();
try {
  await withIsolatedApp({ name: "selected-row-contrast", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: VIEWPORT }, async (app) => {
    await openLightTaskList(app.page);
    await checkHoveredTickedRow(app.page);
    await checkTickedLooksDifferent(app.page);
    await checkEveryTickedText(app);
    await checkDarkRed(app.page);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
