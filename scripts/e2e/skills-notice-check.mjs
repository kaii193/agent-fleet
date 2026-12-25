// The notices about skills must leave every tab usable at the window's usual sizes. The real app on
// an isolated daemon, no model. Run: node scripts/e2e/skills-notice-check.mjs [screenshot folder]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_SKILL_NAMES } from "../../packages/daemon/src/skill-installer.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-skills-notice-shots-")));
const EVERYONE = "*S-1-1-0";
const TABS = ["fleet", "tasks", "prs", "workers", "agents", "workflows"];
const DEFAULT_WINDOW = { width: 1280, height: 860 };
const WINDOWS = [DEFAULT_WINDOW, { width: 1366, height: 768 }];
const MIN_TAB_SHARE = 0.45;
const LONG_REASON_REPEATS = 200;
const PAINT_MS = 400;

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const blockWriting = (folder) => execFileSync("icacls", [folder, "/deny", `${EVERYONE}:(WD,AD)`], { stdio: "ignore" });
const blockReading = (folder) => execFileSync("icacls", [folder, "/deny", `${EVERYONE}:(RD)`], { stdio: "ignore" });
const unblock = (folder) => execFileSync("icacls", [folder, "/remove:d", EVERYONE], { stdio: "ignore" });

const measure = (page) =>
  page.evaluate(`(() => {
    const notice = document.querySelector('[data-testid="skills-failure"]').getBoundingClientRect();
    const tab = document.querySelector(".body").getBoundingClientRect();
    return { window: innerHeight, notice: Math.round(notice.height), tab: Math.round(Math.min(tab.bottom, innerHeight) - tab.top) };
  })()`);

async function checkEveryTab(page, scene) {
  for (const { width, height } of WINDOWS) {
    await page.resize(width, height, "light");
    for (const tab of TABS) {
      await page.click(`tab-${tab}`);
      await sleep(PAINT_MS);
      const size = await measure(page);
      check(`${scene}, ${width}x${height}, tab ${tab}: at least ${MIN_TAB_SHARE * 100}% of the window is left for the tab`, size.tab >= size.window * MIN_TAB_SHARE, JSON.stringify(size));
      await page.shoot(`${scene.replaceAll(" ", "-")}-${width}x${height}-${tab}`);
    }
  }
}

async function withSkillsFolder(name, prepare, use) {
  const home = mkdtempSync(join(tmpdir(), `agent-fleet-${name}-`));
  const skillsDir = join(home, "skills");
  mkdirSync(skillsDir);
  const blocked = prepare(skillsDir);
  try {
    await withIsolatedApp({ name, projects: [], createState: () => ({ runs: [] }), shotsDir: SHOTS, viewport: DEFAULT_WINDOW, environment: { AGENT_FLEET_SKILLS_DIR: skillsDir } }, (app) => use({ ...app, skillsDir }));
  } finally {
    for (const folder of blocked) unblock(folder);
    await deleteTemporaryFolder(home);
  }
}

function putOwnCopy(skillsDir, name) {
  mkdirSync(join(skillsDir, name));
  writeFileSync(join(skillsDir, name, "SKILL.md"), `---\nname: ${name}\ndescription: mine\n---\nmy own rules\n`);
}

const occurrences = (text, part) => text.split(part).length - 1;

await buildAppWhenOutdated();

await withSkillsFolder(
  "notice-no-write",
  (skillsDir) => {
    blockWriting(skillsDir);
    return [skillsDir];
  },
  async ({ page, daemon }) => {
    await waitUntil("the failure notice", () => page.exists("skills-failure"));
    const notice = await page.text("skills-failure");
    console.log(`   on screen: ${notice}`);
    check("no write permission: the reason is told once", occurrences(notice, "EPERM") === 1);
    check("no write permission: every skill it stopped is named", DEFAULT_SKILL_NAMES.every((name) => notice.includes(name)));
    check("no write permission: the daemon still answers", (await daemon("listAgents")).length > 0 && (await page.text("connection-status")) === "daemon connected");
    await checkEveryTab(page, "no write permission");
    await page.evaluate(`document.querySelector('[data-testid="skills-failure"] .skills-notice').append(${JSON.stringify("a very long reason ".repeat(LONG_REASON_REPEATS))})`);
    await checkEveryTab(page, "a very long reason");
  },
);

await withSkillsFolder(
  "notice-no-read",
  (skillsDir) => {
    const folders = DEFAULT_SKILL_NAMES.map((name) => join(skillsDir, name));
    for (const name of DEFAULT_SKILL_NAMES) putOwnCopy(skillsDir, name);
    for (const folder of folders) blockReading(folder);
    return folders;
  },
  async ({ page }) => {
    await waitUntil("the failure notice", () => page.exists("skills-failure"));
    const notice = await page.text("skills-failure");
    console.log(`   on screen: ${notice}`);
    check("each skill's own folder blocked: reasons that differ only in the skill's name are told once", occurrences(notice, "EPERM") === 1 && DEFAULT_SKILL_NAMES.every((name) => notice.includes(name)));
    await checkEveryTab(page, "each folder blocked");
  },
);

await withSkillsFolder(
  "notice-edited",
  (skillsDir) => {
    for (const name of DEFAULT_SKILL_NAMES) putOwnCopy(skillsDir, name);
    return [];
  },
  async ({ page, skillsDir }) => {
    await page.click("tab-agents");
    await waitUntil("the update notice", () => page.exists("skill-updates"));
    await sleep(PAINT_MS);
    const notice = await page.text("skill-updates");
    console.log(`   on screen: ${notice}`);
    check("every skill changed: one sentence names them all, the folder and how to take a new version", occurrences(notice, skillsDir) === 1 && DEFAULT_SKILL_NAMES.every((name) => notice.includes(name)) && notice.includes("delete the folder"));
    await page.shoot("every-skill-changed-agents");
  },
);

const failed = results.filter((passed) => !passed).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${results.length - failed} of ${results.length} checks passed; screenshots in ${SHOTS}`);
process.exit(failed === 0 ? 0 : 1);
