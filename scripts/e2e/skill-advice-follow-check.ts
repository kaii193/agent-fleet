// Following the app's advice about skills must really bring a default skill back. The real app
// launches its own isolated daemon, so its restart button is the one a person presses. No model.
// Run: node scripts/e2e/skill-advice-follow-check.ts [screenshot folder]
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUNDLED_SKILLS_DIR, DEFAULT_SKILL_NAMES, SKILL_MARKER_FILE } from "../../packages/daemon/src/skill-installer.ts";
import { APP_DIR, buildAppWhenOutdated, freePort, isolatedEnvironment, openPage, sleep, waitForExit, waitUntil } from "../lib/app-harness.mjs";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-skill-advice-shots-")));
const VIEWPORT = { width: 1280, height: 1000 };
const PAINT_MS = 400;
const CONNECT_TIMEOUT_MS = 30_000;
const EVERYONE = "*S-1-1-0";
const BUTTON = "Khởi động lại daemon";
const APP_ADVICE = `press "${BUTTON}" in the Agents tab`;
const README_ADVICE = `bấm **${BUTTON}** trong tab Agents`;
const OLD_APP_ADVICE = "restart Agent Fleet";
const OLD_README_ADVICE = "mở lại Agent Fleet";
const INSTALLER = "node scripts/install.mjs";
const DEFAULT_SKILL = "af-planning";
const OPTIONAL_SKILL = "af-frontend-patterns";
const DEFAULT_LABEL = "skill mặc định";
const OPTIONAL_LABEL = "[skill tuỳ chọn]";

const KEPT_SKILL_ROWS = [
  { file: "README.md", firstCell: "App báo bạn đã sửa một skill" },
  { file: "README.md", firstCell: "App báo không biết một skill có bị sửa hay không" },
  { file: "skills/README.md", firstCell: "Bạn đã sửa" },
  { file: "skills/README.md", firstCell: "Không rõ nguồn gốc" },
];
const FAILURE_ROW = { file: "README.md", firstCell: "App báo không cài được skill" };

type Page = Awaited<ReturnType<typeof openPage>>;

interface Scene {
  skillsDir: string;
  page: () => Page;
  reopenApp: () => Promise<void>;
  pressRestart: () => Promise<void>;
  daemonStarts: () => number;
}

const results: boolean[] = [];
function check(name: string, passed: boolean, detail = ""): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const blockWriting = (folder: string) => execFileSync("icacls", [folder, "/deny", `${EVERYONE}:(WD,AD)`], { stdio: "ignore" });
const unblock = (folder: string) => execFileSync("icacls", [folder, "/remove:d", EVERYONE], { stdio: "ignore" });

function putEditedCopy(skillsDir: string, name: string): void {
  mkdirSync(join(skillsDir, name));
  writeFileSync(join(skillsDir, name, "SKILL.md"), `---\nname: ${name}\ndescription: mine\n---\nmy own rules\n`);
  writeFileSync(join(skillsDir, name, SKILL_MARKER_FILE), JSON.stringify({ hash: "hash of an older version" }));
}

function isBundledCopy(skillsDir: string, name: string): boolean {
  const installed = join(skillsDir, name, "SKILL.md");
  return existsSync(installed) && readFileSync(installed).equals(readFileSync(join(BUNDLED_SKILLS_DIR, name, "SKILL.md")));
}

function daemonPids(dataDir: string): number[] {
  const logFile = join(dataDir, "daemon.log");
  if (!existsSync(logFile)) return [];
  return [...readFileSync(logFile, "utf8").matchAll(/agent-fleet daemon (\d+) listening on/g)].map((match) => Number(match[1]));
}

async function stopIsolatedDaemon(pipe: string, dataDir: string): Promise<void> {
  if (!(await isDaemonListening(pipe))) return;
  await requestDaemon(pipe, "shutdown").catch(() => undefined);
  try {
    await waitUntil("the isolated daemon to stop", async () => !(await isDaemonListening(pipe)));
  } catch {
    const pid = daemonPids(dataDir).at(-1);
    console.log(`The isolated daemon ${pid} did not stop when asked; ending it`);
    if (pid) process.kill(pid);
  }
}

async function withRealApp(name: string, prepare: (skillsDir: string) => void, use: (scene: Scene) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), `agent-fleet-${name}-`));
  const [dataDir, skillsDir] = [join(home, "data"), join(home, "skills")];
  const pipe = `\\\\.\\pipe\\agent-fleet-${name}-${process.pid}`;
  let app: ChildProcess | null = null;
  let page: Page | null = null;
  const currentPage = () => {
    if (!page) throw new Error("The app is not open");
    return page;
  };
  const waitForConnection = () => waitUntil("daemon connected", async () => (await currentPage().text("connection-status")) === "daemon connected", CONNECT_TIMEOUT_MS);
  const daemonStarts = () => daemonPids(dataDir).length;
  const openApp = async () => {
    const port = await freePort();
    const electron = createRequire(join(APP_DIR, "package.json"))("electron");
    const switches = [`--remote-debugging-port=${port}`, `--user-data-dir=${join(home, "user-data")}`, "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
    app = spawn(electron, [APP_DIR, ...switches], { env: isolatedEnvironment(dataDir, pipe, { AGENT_FLEET_SKILLS_DIR: skillsDir }), stdio: "ignore" });
    page = await openPage(port, SHOTS);
    await waitForConnection();
    await currentPage().resize(VIEWPORT.width, VIEWPORT.height, "light");
    await currentPage().click("tab-agents");
    await waitUntil("the restart button", () => currentPage().exists("restart-daemon"));
  };
  const reopenApp = async () => {
    currentPage().quitApp();
    if (app && !(await waitForExit(app))) throw new Error("The app did not quit");
    currentPage().close();
    page = null;
    app = null;
    await openApp();
  };
  const pressRestart = async () => {
    const startsBefore = daemonStarts();
    await currentPage().evaluate("window.confirm = () => true");
    await currentPage().click("restart-daemon");
    await waitUntil("the daemon to start again", () => daemonStarts() > startsBefore, CONNECT_TIMEOUT_MS);
    await waitForConnection();
  };
  try {
    mkdirSync(dataDir);
    mkdirSync(skillsDir);
    prepare(skillsDir);
    await openApp();
    await use({ skillsDir, page: currentPage, reopenApp, pressRestart, daemonStarts });
  } finally {
    unblock(skillsDir);
    (page as Page | null)?.close();
    const openedApp = app as ChildProcess | null;
    if (openedApp) {
      openedApp.kill();
      await waitForExit(openedApp);
    }
    await stopIsolatedDaemon(pipe, dataDir);
    await sleep(500);
    await deleteTemporaryFolder(home);
  }
}

const messagesOf = (page: Page, notice: string): Promise<string[]> =>
  page.evaluate(`[...document.querySelectorAll('[data-testid="${notice}"] span')].map((span) => span.textContent)`);

async function checkNamesRealButton(page: Page, label: string, message: string): Promise<void> {
  const button: string = (await page.text("restart-daemon")) ?? "";
  const quoted = /"([^"]+)"/.exec(message)?.[1];
  check(`${label}: the quoted name is the text on the real button`, quoted !== undefined && button.includes(quoted), `message "${quoted}", button "${button.trim()}"`);
}

async function shootAgentsTab(page: Page, name: string): Promise<void> {
  await sleep(PAINT_MS);
  await page.shoot(name);
}

async function checkEditedSkills({ skillsDir, page, reopenApp, pressRestart, daemonStarts }: Scene): Promise<void> {
  await waitUntil("the update notice", () => page().exists("skill-updates"));
  const messages = await messagesOf(page(), "skill-updates");
  const defaultMessage = messages.find((text) => text.includes(DEFAULT_SKILL)) ?? "";
  const optionalMessage = messages.find((text) => text.includes(OPTIONAL_SKILL)) ?? "";
  console.log(`   [edited default skill] ${defaultMessage}\n   [edited optional skill] ${optionalMessage}`);
  const folder = join(skillsDir, DEFAULT_SKILL);
  check("edited default skill: delete the folder, then press the button in the Agents tab", defaultMessage.includes(`delete ${folder} and ${APP_ADVICE}`));
  check(`edited default skill: no "${OLD_APP_ADVICE}"`, defaultMessage !== "" && !defaultMessage.includes(OLD_APP_ADVICE));
  await checkNamesRealButton(page(), "edited default skill", defaultMessage);
  const deleteAt = optionalMessage.indexOf(`delete ${join(skillsDir, OPTIONAL_SKILL)}`);
  check(`edited optional skill: delete the folder, then run ${INSTALLER}`, deleteAt >= 0 && optionalMessage.indexOf(INSTALLER) > deleteAt);
  check("edited optional skill: no restart is advised", optionalMessage !== "" && !optionalMessage.includes(BUTTON) && !optionalMessage.includes(OLD_APP_ADVICE));
  await shootAgentsTab(page(), "agents-edited-skills");

  await deleteTemporaryFolder(folder);
  await reopenApp();
  check(`app closed and opened again, same daemon: ${DEFAULT_SKILL} is still missing`, daemonStarts() === 1 && !existsSync(folder), `daemon starts: ${daemonStarts()}, folder exists: ${existsSync(folder)}`);
  await pressRestart();
  check(`"${BUTTON}" pressed: ${DEFAULT_SKILL} is back, as bundled`, daemonStarts() === 2 && isBundledCopy(skillsDir, DEFAULT_SKILL), `daemon starts: ${daemonStarts()}, folder exists: ${existsSync(folder)}`);
  const isSettled = async () => {
    const left = await messagesOf(page(), "skill-updates");
    return left.length === 1 && left[0]?.includes(OPTIONAL_SKILL);
  };
  check(`the notice no longer names ${DEFAULT_SKILL}`, await waitUntil("the notice to change", isSettled).then(Boolean, () => false));
}

async function checkBlockedFolder({ skillsDir, page, pressRestart }: Scene): Promise<void> {
  await waitUntil("the failure notice", () => page().exists("skills-failure"));
  const advice = (await messagesOf(page(), "skills-failure")).at(-1) ?? "";
  const notice = (await page().text("skills-failure")) ?? "";
  console.log(`   [folder not writable] ${notice}`);
  check("folder not writable: make it writable, then press the button in the Agents tab", advice === `Make the folder writable, then ${APP_ADVICE}.`);
  check(`folder not writable: no "${OLD_APP_ADVICE}"`, notice !== "" && !notice.includes(OLD_APP_ADVICE));
  await checkNamesRealButton(page(), "folder not writable", advice);
  await shootAgentsTab(page(), "agents-folder-not-writable");

  check("folder not writable: no default skill is installed", DEFAULT_SKILL_NAMES.every((name) => !existsSync(join(skillsDir, name))));
  unblock(skillsDir);
  await pressRestart();
  const installed = DEFAULT_SKILL_NAMES.filter((name) => isBundledCopy(skillsDir, name));
  check("folder writable again and the button pressed: every default skill is installed", installed.length === DEFAULT_SKILL_NAMES.length, `${installed.length} of ${DEFAULT_SKILL_NAMES.length}`);
  const isGone = async () => !(await page().exists("skills-failure"));
  check("the failure notice is gone", await waitUntil("the notice to go", isGone).then(Boolean, () => false));
}

function readRow(file: string, firstCell: string): string {
  const lines = readFileSync(join(ROOT, file), "utf8").split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`| ${firstCell}`));
  const row = lines[index] ?? "";
  console.log(`   ${file}:${index + 1} ${row}`);
  return row;
}

function checkKeptSkillRow(file: string, firstCell: string): void {
  const row = readRow(file, firstCell);
  const [defaultAt, optionalAt] = [row.indexOf(DEFAULT_LABEL), row.indexOf(OPTIONAL_LABEL)];
  const hasBoth = defaultAt >= 0 && optionalAt > defaultAt;
  const [defaultAdvice, optionalAdvice] = [row.slice(defaultAt, optionalAt), row.slice(optionalAt)];
  check(`${file}, "${firstCell}": a default skill comes back with the button`, hasBoth && defaultAdvice.includes(README_ADVICE) && !row.includes(OLD_README_ADVICE));
  check(`${file}, "${firstCell}": an optional skill comes back with ${INSTALLER}`, hasBoth && optionalAdvice.includes(INSTALLER) && !optionalAdvice.includes(README_ADVICE));
}

mkdirSync(SHOTS, { recursive: true });
await buildAppWhenOutdated();
await withRealApp("advice-edited", (skillsDir) => [DEFAULT_SKILL, OPTIONAL_SKILL].forEach((name) => putEditedCopy(skillsDir, name)), checkEditedSkills);
await withRealApp("advice-blocked", blockWriting, checkBlockedFolder);
for (const { file, firstCell } of KEPT_SKILL_ROWS) checkKeptSkillRow(file, firstCell);
const failureRow = readRow(FAILURE_ROW.file, FAILURE_ROW.firstCell);
check(`${FAILURE_ROW.file}, "${FAILURE_ROW.firstCell}": the button is named`, failureRow.includes(README_ADVICE) && !failureRow.includes(OLD_README_ADVICE));

const failed = results.filter((passed) => !passed).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${results.length - failed} of ${results.length} checks passed; screenshots in ${SHOTS}`);
process.exit(failed === 0 ? 0 : 1);
