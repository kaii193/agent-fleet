import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, withIsolatedApp } from "../lib/app-harness.mjs";
import {
  areReadable,
  DARK_RED,
  describeBadge,
  describeLowest,
  FAILED_BADGE,
  FAILED_LABEL,
  LIST,
  measureHoveredBadge,
  MIN_CONTRAST,
  MIN_HOVERED_CONTRAST,
  openLightTaskList,
  readBadge,
  readTextContrast,
  restPointerOutsideList,
  SETTLE_MS,
  TICKED_FAILED_BADGE,
  tickRowOf,
  toHex,
  untickRowOf,
} from "../lib/task-list-contrast.mjs";
import { createState, PROJECTS } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-hover-contrast-shots-")));
const VIEWPORT = { width: 1600, height: 950 };
const OLD_LIGHT_RED = "#be272d";

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function checkHoveredRow(page) {
  const current = await measureHoveredBadge(page, FAILED_BADGE, "1-light-pointer-on-failed-row");
  check(`1 light, pointer on the row: "${FAILED_LABEL}" reaches ${MIN_HOVERED_CONTRAST}:1`, current.label === FAILED_LABEL && current.ratio >= MIN_HOVERED_CONTRAST, describeBadge(current));

  await page.evaluate(`document.documentElement.style.setProperty("--failed", "${OLD_LIGHT_RED}")`);
  const old = await measureHoveredBadge(page, FAILED_BADGE);
  await page.evaluate(`document.documentElement.style.removeProperty("--failed")`);
  check(`1 the old red ${OLD_LIGHT_RED} on the same row stays below ${MIN_HOVERED_CONTRAST}:1`, toHex(old.color) === OLD_LIGHT_RED && old.ratio < MIN_HOVERED_CONTRAST, describeBadge(old));
}

async function checkPointerOutside(page) {
  await restPointerOutsideList(page, "2-light-pointer-outside");
  const texts = await readTextContrast(page, LIST);
  check(`2 light, pointer outside the list: every enabled text reaches ${MIN_CONTRAST}:1`, areReadable(texts), describeLowest(texts));
}

async function checkTickedRow(page) {
  await tickRowOf(page, FAILED_BADGE);
  const hovered = await measureHoveredBadge(page, TICKED_FAILED_BADGE, "2-light-pointer-on-ticked-failed-row");
  check(`2 light, ticked row, pointer on the row: "${FAILED_LABEL}" reaches ${MIN_HOVERED_CONTRAST}:1`, hovered.label === FAILED_LABEL && hovered.ratio >= MIN_HOVERED_CONTRAST, describeBadge(hovered));

  await restPointerOutsideList(page, "2-light-ticked-failed-row-pointer-outside");
  const resting = await readBadge(page, TICKED_FAILED_BADGE);
  check(`2 light, ticked row, pointer outside the list: "${FAILED_LABEL}" reaches ${MIN_CONTRAST}:1`, resting.label === FAILED_LABEL && resting.ratio >= MIN_CONTRAST, describeBadge(resting));
  await untickRowOf(page, FAILED_BADGE);
}

async function checkDarkRed(page) {
  await page.type("theme-select", "dark");
  await sleep(SETTLE_MS);
  await page.shoot("3-dark-list");
  const { label, color } = await readBadge(page, FAILED_BADGE);
  check(`3 dark: "${FAILED_LABEL}" is still ${DARK_RED}`, label === FAILED_LABEL && toHex(color) === DARK_RED, `"${label}" is ${toHex(color)}`);
}

await buildAppWhenOutdated();
try {
  await withIsolatedApp({ name: "hover-contrast", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: VIEWPORT }, async ({ page }) => {
    await openLightTaskList(page);
    await checkHoveredRow(page);
    await checkPointerOutside(page);
    await checkTickedRow(page);
    await checkDarkRed(page);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
