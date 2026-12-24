import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { CONTRAST_TOOLS, VISIBLE_TEXT_TOOLS } from "../lib/contrast.mjs";
import { createState, PROJECTS } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-theme-shots-")));
const VIEWPORT = { width: 1600, height: 950 };
const WIDTHS = [1600, 1100];
const TABS = ["fleet", "tasks", "prs", "workers", "agents", "workflows"];
const THEMES = ["light", "dark"];
const OPPOSITE = { light: "dark", dark: "light" };
const LABELS = { light: "Light", dark: "Dark", system: "System" };
const SURFACES = {
  light: { page: "rgb(241, 242, 244)", panel: "rgb(255, 255, 255)", text: "rgb(21, 23, 26)" },
  dark: { page: "rgb(18, 19, 21)", panel: "rgb(27, 28, 31)", text: "rgb(236, 238, 241)" },
};
const THEME_KEY = "agent-fleet.theme";
const BROKEN_VALUE = "purple";
const MIN_CONTRAST = 4.5;
const HUE_STEP = 5;
const ARROW_DOWN = 40;
const ARROW_UP = 38;
const ESCAPE = 27;
const TRANSITION_MS = 400;

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const RECORD_FIRST_CONTENT = `
  new MutationObserver((_changes, observer) => {
    if (!document.querySelector("#root")?.firstElementChild) return;
    observer.disconnect();
    window.firstContent = { theme: document.documentElement.dataset.theme ?? null, page: getComputedStyle(document.body).backgroundColor };
  }).observe(document, { childList: true, subtree: true });
`;

function readColours(page) {
  return page.evaluate(`(() => {
    const styleOf = (selector) => getComputedStyle(document.querySelector(selector));
    const field = (selector) => ({ background: styleOf(selector).backgroundColor, text: styleOf(selector).color, scheme: styleOf(selector).colorScheme });
    const select = document.querySelector('[data-testid="theme-select"]');
    return {
      choice: select.selectedOptions[0].textContent,
      page: styleOf("body").backgroundColor,
      text: styleOf("body").color,
      panel: styleOf(".rail").backgroundColor,
      input: field('[data-testid="date-range"] input'),
      select: field('[data-testid="feature-filter"]'),
    };
  })()`);
}

function isTheme(colours, theme) {
  const { page, panel, text } = SURFACES[theme];
  const areFieldsRight = [colours.input, colours.select].every((field) => field.background === panel && field.text === text);
  return colours.page === page && colours.panel === panel && colours.text === text && areFieldsRight;
}

const describeColours = ({ choice, page, panel, input, select }) => `select shows "${choice}", page ${page}, panel ${panel}, input ${input.background}, select ${select.background}`;

const chooseTheme = (page, choice) => page.type("theme-select", choice);

async function showDateInputs(page) {
  await page.click("tab-tasks");
  await waitUntil("the time filter", () => page.exists("time-filter"));
  await page.type("time-filter", "custom");
  await waitUntil("the date inputs", () => page.exists("date-range"));
}

async function checkFollowsSystem(page, name) {
  for (const theme of THEMES) {
    await page.emulateSystemTheme(theme);
    const colours = await readColours(page);
    check(`5 ${name}, system ${theme}: the app is ${theme}`, colours.choice === LABELS.system && isTheme(colours, theme), describeColours(colours));
  }
}

async function checkChoiceAgainstSystem({ page }, criterion, choice) {
  const system = OPPOSITE[choice];
  await chooseTheme(page, "system");
  await page.emulateSystemTheme(system);
  const before = await readColours(page);
  await page.evaluate("window.isSamePage = true");
  await chooseTheme(page, choice);
  const after = await readColours(page);
  const isSamePage = await page.evaluate("window.isSamePage === true");
  const areFieldsRight = [after.input, after.select].every((field) => field.scheme === choice);
  check(`${criterion} system ${system}, pick ${LABELS[choice]}: page, input and select turn ${choice} at once, without a reload`, isTheme(before, system) && isTheme(after, choice) && areFieldsRight && isSamePage, `before: ${describeColours(before)}; after: ${describeColours(after)}; same page ${isSamePage}`);
  await sleep(TRANSITION_MS);
  await page.shoot(`${criterion}-tasks-system-${system}-choice-${choice}`);
}

async function checkIgnoresSystem({ page }, choice) {
  await chooseTheme(page, choice);
  for (const system of [...THEMES, "light"]) {
    await page.emulateSystemTheme(system);
    const colours = await readColours(page);
    check(`3 ${LABELS[choice]} picked, the system changes to ${system}: the app stays ${choice}`, isTheme(colours, choice), describeColours(colours));
  }
}

async function checkWindowFrame({ page }) {
  await page.followRealSystemTheme();
  const isWindowDark = () => page.evaluate(`matchMedia("(prefers-color-scheme: dark)").matches`);
  for (const choice of THEMES) {
    await chooseTheme(page, choice);
    const isDark = choice === "dark";
    await waitUntil(`the window to turn ${choice}`, async () => (await isWindowDark()) === isDark, 5_000).catch(() => undefined);
    check(`${choice === "light" ? 1 : 2} the window frame turns ${choice} too: the main process applied the choice`, (await isWindowDark()) === isDark, `Electron reports dark ${await isWindowDark()}`);
  }
  const refused = await page.evaluate(`window.agentFleet.setWindowTheme(${JSON.stringify(BROKEN_VALUE)})`);
  check("5 the main process refuses an unknown theme and keeps the current one", refused.ok === false && (await isWindowDark()), JSON.stringify(refused));
}

async function checkKeyboard({ page }) {
  await chooseTheme(page, "light");
  await page.emulateSystemTheme("light");
  await page.evaluate(`document.querySelector('[data-testid="theme-select"]').focus()`);
  await page.press("ArrowDown", ARROW_DOWN);
  await waitUntil("the arrow key", async () => (await readColours(page)).choice === LABELS.dark, 3_000).catch(() => undefined);
  const down = await readColours(page);
  check("6 the Down arrow changes Light to Dark, and the colours", down.choice === LABELS.dark && isTheme(down, "dark"), describeColours(down));
  await page.press("ArrowUp", ARROW_UP);
  await waitUntil("the arrow key", async () => (await readColours(page)).choice === LABELS.light, 3_000).catch(() => undefined);
  const up = await readColours(page);
  check("6 the Up arrow changes Dark back to Light, and the colours", up.choice === LABELS.light && isTheme(up, "light"), describeColours(up));
  const { role, name, value } = await page.accessibilityOf("theme-select");
  check('6 a screen reader gets the name "Theme" and the current choice', name === "Theme" && value === LABELS.light, `role ${role}, name "${name}", value "${value}"`);
}

function readSelectPlace(page) {
  return page.evaluate(`(() => {
    const select = document.querySelector('header.top [data-testid="theme-select"]');
    if (!select) return null;
    const box = select.getBoundingClientRect();
    const isInWindow = box.width > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    return { isInWindow, isOnTop: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === select, place: Math.round(box.left) + "," + Math.round(box.top) };
  })()`);
}

async function shootHeader(page, name) {
  const clip = await page.evaluate(`(() => { const { x, y, width, height } = document.querySelector("header.top").getBoundingClientRect(); return { x, y, width, height }; })()`);
  await page.shoot(name, clip);
}

async function checkEveryTab({ page }) {
  for (const width of WIDTHS) {
    await page.resize(width, VIEWPORT.height, "light");
    const places = [];
    for (const tab of TABS) {
      await page.click(`tab-${tab}`);
      await waitUntil(`the ${tab} tab`, () => page.evaluate(`document.querySelector('[data-testid="tab-${tab}"]').getAttribute("aria-selected") === "true"`));
      places.push({ tab, ...(await readSelectPlace(page)) });
    }
    check(`6 ${width} px: the control is visible in the header of every tab`, places.every((entry) => entry.isInWindow && entry.isOnTop), places.map(({ tab, place }) => `${tab} at ${place}`).join("; "));
    await shootHeader(page, `6-header-${width}`);
  }
  await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
  await showDateInputs(page);
}

async function checkReopen({ page, restartApp }, choice) {
  await chooseTheme(page, choice);
  const reopened = await restartApp();
  await reopened.emulateSystemTheme(OPPOSITE[choice]);
  await showDateInputs(reopened);
  const colours = await readColours(reopened);
  check(`4 ${LABELS[choice]} picked, the app quit and opened again, system ${OPPOSITE[choice]}: still ${LABELS[choice]}`, colours.choice === LABELS[choice] && isTheme(colours, choice), describeColours(colours));
  return reopened;
}

async function checkFirstContent({ page, reloadPage }, choice) {
  await chooseTheme(page, choice);
  await page.emulateSystemTheme(OPPOSITE[choice]);
  await reloadPage();
  const first = await page.evaluate("window.firstContent ?? null");
  check(`4 ${LABELS[choice]} saved, system ${OPPOSITE[choice]}: the first content already has the ${choice} colours`, first?.theme === choice && first.page === SURFACES[choice].page, JSON.stringify(first));
}

async function checkSystemAgain({ page, reloadPage }) {
  await showDateInputs(page);
  await chooseTheme(page, "light");
  await chooseTheme(page, "system");
  await checkFollowsSystem(page, "System picked");
  await page.evaluate(`localStorage.setItem("${THEME_KEY}", "${BROKEN_VALUE}")`);
  await reloadPage();
  await showDateInputs(page);
  await checkFollowsSystem(page, `the saved value is "${BROKEN_VALUE}"`);
}

function measureContrast(page, { root, main, notes }) {
  return page.evaluate(`(() => {
    ${VISIBLE_TEXT_TOOLS}
    ${CONTRAST_TOOLS}
    const root = document.querySelector(${JSON.stringify(root)});
    const isEnabled = (element) => !element.closest(":disabled");
    const measured = textNodesOf(root).filter((node) => isEnabled(node.parentElement)).map((node) => ({ element: node.parentElement, text: node.data.trim().slice(0, 40), ratio: contrastOf(node.parentElement) }));
    for (const field of root.querySelectorAll("input, select, textarea")) {
      if (!isShown(field) || !isEnabled(field)) continue;
      measured.push({ element: field, text: "field " + (field.dataset.testid ?? field.type), ratio: contrastOf(field) });
      if (field.placeholder) measured.push({ element: field, text: "placeholder " + field.placeholder.slice(0, 30), ratio: contrastOf(field, "::placeholder") });
    }
    measured.sort((left, right) => left.ratio - right.ratio);
    const lowestIn = (selector) => measured.find((entry) => !entry.element.matches("input, select, textarea") && entry.element.closest(selector))?.ratio ?? null;
    return { count: measured.length, main: lowestIn(${JSON.stringify(main)}), notes: lowestIn(${JSON.stringify(notes)}), lowest: measured.slice(0, 3).map(({ text, ratio }) => ({ text, ratio })) };
  })()`);
}

async function checkContrast(page, name, areas) {
  const { count, main, notes, lowest } = await measureContrast(page, areas);
  const isReadable = [main, notes, lowest[0].ratio].every((ratio) => ratio !== null && ratio >= MIN_CONTRAST);
  check(`7 light, ${name}: every enabled text reaches ${MIN_CONTRAST}:1`, isReadable, `main text ${main?.toFixed(2)}:1, notes ${notes?.toFixed(2)}:1, lowest of ${count} texts ${lowest.map(({ text, ratio }) => `${ratio.toFixed(2)} "${text}"`).join(", ")}`);
}

async function checkFeatureColours(page) {
  const worst = await page.evaluate(`(() => {
    ${VISIBLE_TEXT_TOOLS}
    ${CONTRAST_TOOLS}
    const measured = [];
    for (const element of document.querySelectorAll('[style*="--feature-hue"]')) {
      const hue = element.style.getPropertyValue("--feature-hue");
      for (let tried = 0; tried < 360; tried += ${HUE_STEP}) {
        element.style.setProperty("--feature-hue", tried);
        for (const node of textNodesOf(element)) if (!node.parentElement.closest(":disabled")) measured.push({ hue: tried, text: node.data.trim().slice(0, 40), ratio: contrastOf(node.parentElement) });
      }
      element.style.setProperty("--feature-hue", hue);
    }
    return measured.sort((left, right) => left.ratio - right.ratio)[0] ?? null;
  })()`);
  check(`7 light, a feature of any colour reaches ${MIN_CONTRAST}:1`, worst !== null && worst.ratio >= MIN_CONTRAST, worst ? `lowest ${worst.ratio.toFixed(2)} "${worst.text}" at hue ${worst.hue}` : "no feature is shown");
}

async function checkLightScreens({ page }) {
  await page.emulateSystemTheme("dark");
  await chooseTheme(page, "light");
  await page.type("time-filter", "all");
  await waitUntil("the board", () => page.exists("task-item"));
  await sleep(TRANSITION_MS);
  await page.shoot("7-light-board");
  await page.evaluate(`for (const head of document.querySelectorAll('.task-group-head[aria-expanded="false"]')) head.click()`);
  await waitUntil("every group to open", () => page.evaluate(`!document.querySelector('.task-group-head[aria-expanded="false"]')`));
  await checkContrast(page, "the board", { root: ".app", main: ".task-card-title strong", notes: ".task-card-note, .muted" });
  await checkFeatureColours(page);

  await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="person-plan"]').click()`);
  await waitUntil("the task detail", () => page.exists("task-documents-section"));
  await page.shoot("7-light-task-detail");
  await page.evaluate(`for (const fold of document.querySelectorAll('[data-testid="task-detail"] details')) fold.open = true`);
  await checkContrast(page, "a task detail", { root: '[data-testid="task-detail"]', main: ".task-summary-text", notes: ".muted" });
  await page.press("Escape", ESCAPE);
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));

  await page.click("open-new-task");
  await waitUntil("the form", () => page.exists("task-title-input"));
  await page.shoot("7-light-new-task-form");
  await checkContrast(page, "the new task form", { root: ".modal", main: "label", notes: ".muted" });
  await page.press("Escape", ESCAPE);
  await waitUntil("the form to close", async () => !(await page.exists("task-title-input")));

  await page.click("task-layout-list");
  await waitUntil("the list", () => page.exists("task-list-row"));
  await checkContrast(page, "the task list", { root: ".app", main: ".task-list .link-button", notes: ".muted" });
}

await buildAppWhenOutdated();
try {
  await withIsolatedApp({ name: "theme", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: VIEWPORT }, async (app) => {
    await showDateInputs(app.page);
    await checkFollowsSystem(app.page, "nothing saved");
    await checkChoiceAgainstSystem(app, 1, "light");
    await checkChoiceAgainstSystem(app, 2, "dark");
    for (const choice of THEMES) await checkIgnoresSystem(app, choice);
    await checkWindowFrame(app);
    await checkKeyboard(app);
    await checkEveryTab(app);
    let page = app.page;
    for (const choice of ["dark", "light"]) page = await checkReopen({ ...app, page }, choice);
    const reopened = { ...app, page };
    await page.runOnEveryNewDocument(RECORD_FIRST_CONTENT);
    for (const choice of THEMES) await checkFirstContent(reopened, choice);
    await checkSystemAgain(reopened);
    await checkLightScreens(reopened);
  });
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
