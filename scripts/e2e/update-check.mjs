import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildAppWhenOutdated, deleteFolder, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { agentEnvironment, createAgentControl, createState, createTask, hashOf, isAlive, startReleaseServer, withUpdatableApp } from "../lib/update-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-update-shots-")));
const FIRST_VERSION = "1.0.0";
const NEW_VERSION = "99.0.1";
const NEXT_VERSION = "99.0.2";
const LAST_VERSION = "99.0.3";
const QUIET_MS = 1_500;
const NOT_STARTED_MS = 4_000;
const STEP_TIMEOUT_MS = 30_000;
const INSTALLER_ARGUMENTS = "--updated /S --force-run /currentuser";
const UPDATE_BACKUP = /^state\.json\.before-update-.*\.bak$/;
const OTHER_BACKUPS = ["state.json.before-not-needed-abc.bak", "state.json.before-update-by-hand.bak"];
const OLD_BACKUPS = [1, 2, 3, 4, 5, 6].map((day) => `state.json.before-update-0.9.${day}-to-0.9.${day + 1}-2026010${day}000000000.bak`);

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isAppImport = specifier.startsWith(".") && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/packages/app/src/");
    return nextResolve(isAppImport ? `${specifier}.ts` : specifier, context);
  },
});

const waitForText = (page, testId, expected, timeoutMs = STEP_TIMEOUT_MS) => waitUntil(`${testId} to say "${expected}"`, async () => (await page.text(testId))?.includes(expected), timeoutMs);
const waitForElement = (page, testId) => waitUntil(testId, () => page.exists(testId), STEP_TIMEOUT_MS);

async function openDialog(page) {
  if (!(await page.exists("update-dialog"))) await page.click("update-button");
  await waitForElement(page, "update-dialog");
}

async function pressCheckForUpdates(page) {
  await page.click("tab-agents");
  await waitForElement(page, "check-for-updates");
  await page.click("check-for-updates");
}

async function dismissBanners(page) {
  await page.evaluate(`for (const button of document.querySelectorAll(".notice-banner button, .error-banner button")) button.click()`);
  await waitUntil("the banners to close", async () => !(await page.exists("notice-banner")) && !(await page.exists("error-banner")));
}

async function closeDialog(page) {
  await page.press("Escape", 27);
  await waitUntil("the dialog to close", async () => !(await page.exists("update-dialog")));
}

async function openAfterCheck({ openApp }, server, options) {
  const before = server.state.listRequests;
  const page = await openApp(options);
  await waitUntil("the app to ask for releases", () => server.state.listRequests > before);
  await sleep(QUIET_MS);
  return page;
}

async function checkVisibility(app, server) {
  const { releaseOf, state } = server;
  const hidden = [
    ["the same version", [releaseOf(FIRST_VERSION)]],
    ["only an older version", [releaseOf("0.0.9")]],
    ["only a draft", [releaseOf(NEW_VERSION, { draft: true })]],
    ["only a pre-release", [releaseOf(NEW_VERSION, { prerelease: true })]],
  ];
  for (const [name, releases] of hidden) {
    state.releases = releases;
    const page = await openAfterCheck(app, server, { version: FIRST_VERSION });
    check(`2 ${name} on GitHub: no update button`, !(await page.exists("update-button")), `button shown: ${await page.exists("update-button")}`);
    await app.closeApp();
  }

  state.releases = [releaseOf("98.0.0"), releaseOf(NEW_VERSION), releaseOf(FIRST_VERSION)];
  const page = await openAfterCheck(app, server, { version: FIRST_VERSION });
  await waitForText(page, "update-button", `Update ${NEW_VERSION}`);
  await page.shoot("1-header-button");
  await openDialog(page);
  await waitForElement(page, "update-start");
  await page.shoot("1-update-dialog");
  const shown = { current: await page.text("update-current-version"), next: await page.text("update-new-version"), notes: await page.text("update-notes"), button: await page.text("update-start") };
  check("1 a newer version: the header button names it, the dialog shows both versions, the notes and Update", shown.current === FIRST_VERSION && shown.next === NEW_VERSION && shown.notes.includes("The board opens faster") && shown.button === "Update", JSON.stringify(shown));
  await page.resize(1100, 860, "dark");
  await page.shoot("1-update-dialog-dark");
  const overflow = await page.evaluate("document.documentElement.scrollWidth > innerWidth");
  check("1 the header does not overflow at 1100 px", !overflow);
  await app.closeApp();
}

async function checkSourceApp(app, server) {
  server.state.releases = [server.releaseOf(NEW_VERSION)];
  const page = await openAfterCheck(app, server, { version: FIRST_VERSION, isInstalled: false });
  await openDialog(page);
  await page.shoot("11-from-source");
  const text = await page.text("update-from-source");
  const buttons = await Promise.all(["update-start", "update-now", "update-when-idle"].map((id) => page.exists(id)));
  const refused = await page.evaluate(`window.agentFleet.startUpdate("${NEW_VERSION}", "now")`);
  check("11 from source: the dialog says to run git pull and has no Update button", text.includes("git pull") && !buttons.includes(true) && refused.ok === false, `"${text}", asked anyway: ${refused.error}`);
  await app.closeApp();
}

async function checkOffline(app, server) {
  server.state.releases = [server.releaseOf(NEW_VERSION)];
  const failures = [
    ["no network", () => server.stop(), "Could not reach GitHub"],
    ["GitHub answers HTTP 500", () => Object.assign(server.state, { isFailing: true }), "HTTP 500"],
  ];
  for (const [name, breakServer, reason] of failures) {
    await breakServer();
    const page = await app.openApp({ version: FIRST_VERSION });
    await sleep(QUIET_MS * 2);
    await page.click("tab-tasks");
    await waitForElement(page, "feature-filter");
    const isQuiet = !(await page.exists("error-banner")) && !(await page.exists("update-button"));
    check(`7 ${name}, the app checks by itself: no error, and the app works`, isQuiet && (await page.text("connection-status")) === "daemon connected", `error shown: ${await page.exists("error-banner")}, ${await page.text("connection-status")}`);
    await pressCheckForUpdates(page);
    await waitForText(page, "error-banner", reason).catch(() => undefined);
    const shown = await page.text("error-banner");
    check(`7 ${name}, the user presses Check for updates: the error shows`, shown?.includes(reason), `"${shown}"`);
    await page.shoot(`7-${name.includes("500") ? "http-500" : "no-network"}`);
    if (!name.includes("500")) await server.start();
    server.state.isFailing = false;
    await dismissBanners(page);
    await pressCheckForUpdates(page);
    await waitForText(page, "notice-banner", `Version ${NEW_VERSION} is available`);
    check(`7 ${name} is over: the next check finds the update`, (await page.text("update-button")) === `Update ${NEW_VERSION}`);
    await app.closeApp();
  }
}

async function checkBadDownloads(app, server) {
  const page = await app.openApp({ version: FIRST_VERSION });
  const daemonPid = await app.rememberDaemon();
  const cases = [
    ["wrong sha256", { digest: `sha256:${"0".repeat(64)}` }, false, "does not match the published checksum"],
    ["wrong size", { size: 1234 }, false, "has the wrong size"],
    ["no digest", { digest: null }, false, "did not publish a checksum"],
    ["cut-off download", {}, true, "stopped before it finished"],
  ];
  for (const [name, asset, sendsOnlyPart, reason] of cases) {
    server.state.releases = [server.releaseOf(NEW_VERSION, asset)];
    server.state.sendsOnlyPart = sendsOnlyPart;
    await pressCheckForUpdates(page);
    await waitForText(page, "notice-banner", NEW_VERSION);
    await dismissBanners(page);
    await openDialog(page);
    await waitForElement(page, "update-start");
    await page.click("update-start");
    await waitForText(page, "update-error", reason).catch(() => undefined);
    const shown = await page.text("update-error");
    const files = app.downloadedFiles();
    const isSafe = files.length === 0 && app.installerCalls().length === 0 && isAlive(daemonPid);
    check(`4 ${name}: the file is deleted, the installer is not called, the daemon keeps running`, isSafe && shown?.includes(reason), `the app says "${shown}"; files left: ${files.length}; installer calls: ${app.installerCalls().length}`);
    if (name === "wrong sha256") await page.shoot("4-wrong-checksum");
    await closeDialog(page);
  }
  server.state.sendsOnlyPart = false;
  await app.closeApp();
}

function daemonStopTime(dataDir) {
  const line = readFileSync(join(dataDir, "daemon.log"), "utf8").split("\n").findLast((entry) => entry.includes("Shutting down"));
  return line?.split(" ")[0];
}

async function checkFullUpdate(app, server) {
  const { dataDir } = app;
  for (const name of [...OLD_BACKUPS, ...OTHER_BACKUPS]) writeFileSync(join(dataDir, name), name);
  server.state.releases = [server.releaseOf(NEW_VERSION)];
  const page = await openAfterCheck(app, server, { version: FIRST_VERSION });
  await openDialog(page);
  await waitForElement(page, "update-start");
  await page.click("update-start");
  const hasExited = await app.waitForAppExit();
  await waitUntil("the installer to be called", () => app.installerCalls().length > 0);
  await sleep(QUIET_MS);
  const calls = app.installerCalls();
  const [call] = calls;
  const backupTime = /-(\d{17})\.bak$/.exec(call.newestBackup)[1].replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d{3})$/, "$1-$2-$3T$4:$5:$6.$7Z");
  const steps = [["download finished", server.state.downloads.at(-1)], ["daemon told to stop", daemonStopTime(dataDir)], ["state backed up", backupTime], ["installer called", call.at]];
  console.log(steps.map(([step, at]) => `     ${at}  ${step}`).join("\n"));
  const isInOrder = steps.every(([, at], index) => index === 0 || steps[index - 1][1] <= at);
  check("3 the steps run in order, the daemon process is gone before the installer starts, then the app quits", isInOrder && !call.isDaemonAlive && hasExited, `daemon alive when the installer started: ${call.isDaemonAlive}`);
  check("3 the installer is called exactly once with the silent arguments", calls.length === 1 && call.args.join(" ") === INSTALLER_ARGUMENTS, `${calls.length} call: ${call.args.join(" ")}`);
  const stateHash = hashOf(readFileSync(join(dataDir, "state.json")));
  const backupHash = hashOf(readFileSync(join(dataDir, call.newestBackup)));
  check("3 the backup is identical to state.json", stateHash === backupHash && call.stateHash === stateHash && call.backupHash === backupHash, `state.json sha256 ${stateHash}, backup sha256 ${backupHash}`);
  const left = readdirSync(dataDir).filter((name) => /^state\.json\..*\.bak$/.test(name));
  const updateBackups = left.filter((name) => UPDATE_BACKUP.test(name) && !OTHER_BACKUPS.includes(name));
  const expected = [...OLD_BACKUPS.slice(2), call.newestBackup];
  const areOthersKept = OTHER_BACKUPS.every((name) => readFileSync(join(dataDir, name), "utf8") === name);
  check("3 only the 5 newest update backups are left, and the other backups are untouched", [...updateBackups].sort().join() === [...expected].sort().join() && areOthersKept, `\n     ${left.join("\n     ")}`);
}

async function checkUpdatedNotice(app, version, shot, whileOpen = async () => undefined) {
  let page = await app.openApp({ version });
  await waitForText(page, "notice-banner", `Updated to ${version}`);
  await page.click("tab-tasks");
  await waitForElement(page, "feature-filter");
  await whileOpen(page);
  await page.shoot(shot);
  const error = await page.text("error-banner");
  check(`10 the first start on ${version} says "Updated to ${version}" and shows no error`, (await page.text("notice-banner")).includes(`Updated to ${version}`) && error === null, `"${await page.text("notice-banner")}"; error: ${error}; installer files left: ${app.downloadedFiles().length}`);
  await app.closeApp();
  page = await app.openApp({ version });
  await sleep(QUIET_MS);
  check("10 the next start does not say it again", !(await page.exists("notice-banner")));
  return page;
}

async function checkUpdateWhenIdle(app, server, page) {
  const { agents, daemon } = app;
  await createTask(daemon, "First");
  await waitUntil("the first task to run", () => agents.startsOf("First") === 1, STEP_TIMEOUT_MS);
  server.state.releases = [server.releaseOf(NEXT_VERSION)];
  await pressCheckForUpdates(page);
  await waitForText(page, "update-button", `Update ${NEXT_VERSION}`);
  await dismissBanners(page);
  await openDialog(page);
  await waitForElement(page, "update-running-work");
  await page.shoot("5-running-tasks");
  const question = await page.text("update-running-work");
  const choices = [await page.text("update-when-idle"), await page.text("update-now")];
  check("5 one task runs: the dialog says so, says its agent continues where it was, and offers both choices", question.includes("1 task is running") && question.includes("continues from where it was after the update") && !question.includes("starts again from the beginning") && choices.join() === "Update when idle (recommended),Update now", `"${question}" [${choices.join("] [")}]`);

  await page.click("update-when-idle");
  await waitForText(page, "update-button", "Waiting for 1 task");
  await page.shoot("6-waiting");
  await createTask(daemon, "Second");
  await sleep(NOT_STARTED_MS);
  const isHeld = agents.startsOf("Second") === 0;
  await page.click("update-cancel");
  await waitUntil("the second task to run", () => agents.startsOf("Second") === 1, STEP_TIMEOUT_MS).catch(() => undefined);
  check("6 Update when idle, then cancel: the queued task waits, then runs again after the cancel", isHeld && agents.startsOf("Second") === 1 && app.installerCalls().length === 1, `started while waiting: ${!isHeld}, started after the cancel: ${agents.startsOf("Second") === 1}`);

  await waitForText(page, "update-running-work", "2 tasks are running");
  await page.shoot("5-two-running-tasks");
  await page.click("update-when-idle");
  await waitForText(page, "update-button", "Waiting for 2 tasks");
  await createTask(daemon, "Third");
  await sleep(NOT_STARTED_MS);
  const callsWhileWaiting = app.installerCalls().length;
  agents.letFinish("First");
  agents.letFinish("Second");
  const hasExited = await app.waitForAppExit();
  await waitUntil("the installer to be called", () => app.installerCalls().length > 1);
  const starts = ["First", "Second", "Third"].map((title) => agents.startsOf(title));
  check("6 Update when idle: installs only after both running tasks finished their step, and the queued task did not start", hasExited && callsWhileWaiting === 1 && app.installerCalls().length === 2 && starts.join() === "1,1,0", `installer calls while waiting: ${callsWhileWaiting - 1}, after: ${app.installerCalls().length - 1}; starts of First, Second, Third: ${starts.join(", ")}`);
}

async function checkUpdateNow(app, server) {
  const { agents, daemon } = app;
  const interrupted = ["Third", "Fourth"];
  const startsOfInterrupted = () => interrupted.map((title) => agents.startsOf(title));
  server.state.releases = [server.releaseOf(LAST_VERSION)];
  const page = await openAfterCheck(app, server, { version: NEXT_VERSION });
  await waitUntil("the third task to run", () => agents.startsOf("Third") === 1, STEP_TIMEOUT_MS);
  check("6 after the update, the task that waited in the queue runs", true, `starts of Third: ${agents.startsOf("Third")}`);
  await createTask(daemon, "Fourth");
  await waitUntil("the fourth task to run", () => agents.startsOf("Fourth") === 1, STEP_TIMEOUT_MS);
  await openDialog(page);
  await waitForText(page, "update-running-work", "2 tasks are running");
  await page.click("update-now");
  const hasExited = await app.waitForAppExit();
  await waitUntil("the installer to be called", () => app.installerCalls().length > 2);
  check("5 Update now: installs without waiting for the two running tasks", hasExited && app.installerCalls().length === 3 && !app.installerCalls().at(-1).isDaemonAlive);
  let afterReopening = "";
  let cardsAtWork = 0;
  await checkUpdatedNotice(app, LAST_VERSION, "10-updated", async (opened) => {
    await waitUntil("both interrupted tasks to run again", () => startsOfInterrupted().join() === "2,2", STEP_TIMEOUT_MS).catch(() => undefined);
    await waitUntil("the task card", () => opened.exists("task-item"));
    const tasks = (await daemon("listTasks")).filter((task) => interrupted.includes(task.title));
    const runs = await daemon("listRuns");
    const statusesOf = (task) => runs.filter((run) => run.taskId === task.id && run.role === "dev").map((run) => `${run.status} resumed ${run.resumedAt.length}`).sort().join("+");
    afterReopening = tasks.map((task) => `${task.title} ${task.stage} ${statusesOf(task)}`).sort().join(", ");
    const readCardsAtWork = () => opened.evaluate(`[...document.querySelectorAll('[data-testid="task-column-working"] [data-testid="task-item"]')].filter((card) => card.textContent.includes("Writing the code")).length`);
    await waitUntil("the board to show both tasks at work", async () => (await readCardsAtWork()) === interrupted.length, NOT_STARTED_MS).catch(() => undefined);
    cardsAtWork = await readCardsAtWork();
  });
  check("10 the board shows both interrupted tasks with an agent at work", cardsAtWork === interrupted.length, `${cardsAtWork} of ${interrupted.length} cards under Agents working`);
  check("10 both interrupted tasks go on by themselves in the run they had", startsOfInterrupted().join() === "2,2" && afterReopening === "Fourth developing running resumed 1, Third developing running resumed 1", `starts of Third, Fourth: ${startsOfInterrupted().join(", ")}; ${afterReopening}`);
  interrupted.forEach(agents.letFinish);
  await waitUntil("the interrupted tasks to finish", async () => (await app.daemon("listTasks")).every((task) => task.stage === "done"), STEP_TIMEOUT_MS).catch(() => undefined);
  const stages = (await app.daemon("listTasks")).map((task) => `${task.title}: ${task.stage}`);
  check("10 every task ends done after the updates", stages.every((stage) => stage.endsWith(": done")), stages.join(", "));
  await app.closeApp();
}

async function checkDaemonThatDoesNotStop(server) {
  server.state.releases = [server.releaseOf(NEW_VERSION)];
  const agentWork = mkdtempSync(join(tmpdir(), "agent-fleet-update-stuck-agent-"));
  const installerLog = join(agentWork, "installer.jsonl");
  const environment = {
    ...agentEnvironment(agentWork),
    AGENT_FLEET_UPDATE_TEST_API: server.releasesUrl,
    AGENT_FLEET_UPDATE_TEST_VERSION: FIRST_VERSION,
    AGENT_FLEET_UPDATE_TEST_INSTALLER: join(import.meta.dirname, "fake-update-installer.mjs"),
    AGENT_FLEET_FAKE_INSTALLER_LOG: installerLog,
  };
  const agents = createAgentControl(agentWork);
  const swallowedMethods = new Set(["shutdown"]);
  try {
    await withIsolatedApp(
      { name: "update-stuck", projects: [{ id: "shop", name: "shop" }], createState: ({ projects }) => createState(projects), environment, shotsDir: SHOTS, swallowedMethods, viewport: { width: 1280, height: 860 } },
      async ({ page, daemon, projects, requests }) => {
        const git = (...args) => execFileSync("git", ["-c", "user.name=Update check", "-c", "user.email=update-check@example.invalid", ...args], { cwd: projects[0].repoPath, stdio: "ignore" });
        git("init", "--initial-branch=main");
        git("commit", "--allow-empty", "-m", "chore: start");
        await waitForText(page, "update-button", NEW_VERSION);
        const { daemonPid } = await daemon("getUpdateReadiness");
        await openDialog(page);
        await waitForElement(page, "update-start");
        await page.click("update-start");
        await waitUntil("the app to ask the daemon to stop", () => requests.some((request) => request.method === "shutdown"));
        await createTask(daemon, "Queued");
        const wasQueued = agents.startsOf("Queued") === 0;
        await waitForText(page, "update-error", "did not stop");
        await page.shoot("8-daemon-did-not-stop");
        await waitForText(page, "connection-status", "daemon connected");
        await waitUntil("the queued task to run", () => agents.startsOf("Queued") === 1, STEP_TIMEOUT_MS);
        const isInstallerCalled = readdirSync(agentWork).includes("installer.jsonl");
        const isSameDaemon = (await daemon("getUpdateReadiness")).daemonPid === daemonPid;
        check("8 the daemon does not stop: no installer, the reason shows, the same daemon goes on and starts the queued task", !isInstallerCalled && isSameDaemon && wasQueued, `the app says "${await page.text("update-error")}"; installer called: ${isInstallerCalled}; same daemon: ${isSameDaemon}; task waited, then ran: ${wasQueued}`);
        agents.letFinish("Queued");
        await waitUntil("the task to finish", async () => (await daemon("listTasks")).every((task) => task.stage === "done"), STEP_TIMEOUT_MS);
      },
    );
  } finally {
    deleteFolder(agentWork);
  }
}

async function checkFailedBackup() {
  const { UpdateController } = await import("../../packages/app/src/main/update/update-controller.ts");
  const { backUpState } = await import("../../packages/app/src/main/update/state-backup.ts");
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-update-backup-"));
  const unreadableState = join(work, "state.json");
  mkdirSync(unreadableState);
  const calls = [];
  const record = (name, value) => {
    calls.push(name);
    return value;
  };
  const idle = { daemonPid: 42, isHoldingNewWork: true, runningTasks: 0, otherRuns: 0, isIdle: true };
  const controller = new UpdateController({
    currentVersion: FIRST_VERSION,
    canInstall: true,
    daemon: {
      getReadiness: async () => idle,
      holdNewWork: async (isHeld) => record(isHeld ? "hold the queue" : "release the queue", idle),
      stop: async () => record("stop the daemon", true),
      recover: async () => record("start the daemon again"),
    },
    pending: { read: async () => null, write: async () => record("write the marker"), clear: async () => undefined },
    findNewestRelease: async () => ({ version: NEW_VERSION, notes: "", assets: [] }),
    download: async () => record("download", { path: "setup.exe", size: 1, sha256: "a" }),
    verify: async () => undefined,
    backUpState: (from, to) => {
      calls.push("back up the state");
      return backUpState({ statePath: unreadableState, from, to, now: new Date(), reportError: () => undefined });
    },
    startInstaller: async () => record("START THE INSTALLER"),
    installerPathOf: () => "",
    removeDownloads: async () => undefined,
    quit: () => record("QUIT"),
    onStatus: () => undefined,
    reportError: () => undefined,
  });
  try {
    await controller.check();
    controller.start(NEW_VERSION, "now");
    await waitUntil("the update to end", () => controller.getStatus().phase === "idle");
    const isInstallerCalled = calls.includes("START THE INSTALLER");
    const isDaemonStarted = calls.indexOf("start the daemon again") > calls.indexOf("back up the state");
    check("9 the backup fails: the installer is not called and the daemon is started again", !isInstallerCalled && isDaemonStarted && !calls.includes("QUIT"), `installer called: ${isInstallerCalled}; daemon started again: ${isDaemonStarted}; steps: ${calls.join(" → ")}; the app says "${controller.getStatus().error}"`);
  } finally {
    deleteFolder(work);
  }
}

function hashFiles(root, files) {
  return hashOf(files.map((file) => `${file} ${hashOf(readFileSync(join(root, file)))}`).join("\n"));
}

function checkReleaseScript() {
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-release-check-"));
  const origin = join(work, "origin.git");
  const copy = join(work, "agent-fleet");
  const ghLog = join(work, "gh.log");
  const fakeGh = join(work, "gh.mjs");
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Release check", "-c", "user.email=release-check@example.invalid", ...args], { cwd: copy, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const release = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(copy, "scripts", "release.mjs"), ...args], { cwd: copy, encoding: "utf8", env: { ...process.env, AGENT_FLEET_GH: fakeGh } });
    return { status, output: `${stdout}${stderr}`.trim() };
  };
  try {
    writeFileSync(fakeGh, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(ghLog)}, "called\\n");\n`);
    for (const file of files) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(copy, file));
    }
    execFileSync("git", ["init", "--bare", "--initial-branch=master", origin], { stdio: "ignore" });
    git("init", "--initial-branch=master");
    git("config", "core.autocrlf", "false");
    git("add", "-A");
    git("commit", "-m", "chore: start");
    git("commit", "--allow-empty", "-m", "feat(app): update with one button");
    git("remote", "add", "origin", origin);
    git("push", "origin", "master");

    const before = `${hashFiles(copy, files)} ${git("rev-parse", "HEAD")} ${git("for-each-ref")}`;
    const plan = release();
    const after = `${hashFiles(copy, files)} ${git("rev-parse", "HEAD")} ${git("for-each-ref")}`;
    const isUnchanged = before === after && git("status", "--porcelain") === "";
    console.log(plan.output.split("\n").map((line) => `     ${line}`).join("\n"));
    check("12 without --publish: prints the plan, changes no file and does not call gh", plan.status === 0 && plan.output.includes("feat(app): update with one button") && plan.output.includes("--draft") && isUnchanged && !readdirSync(work).includes("gh.log"), `exit ${plan.status}, files, commit and refs unchanged: ${isUnchanged}`);

    const refuses = (name, result, reason) => check(`12 ${name}: refused`, result.status !== 0 && result.output.includes(reason) && !result.output.includes("Steps:"), `exit ${result.status}: ${result.output.replace(/\s+/g, " ")}`);
    writeFileSync(join(copy, "new-file.txt"), "not committed");
    refuses("a dirty working tree", release(), "not clean");
    git("add", "new-file.txt");
    git("commit", "-m", "chore: not pushed");
    refuses("a master ahead of origin", release(), "not the latest master");
    git("push", "origin", "master");
    git("reset", "--hard", "HEAD~1");
    refuses("an outdated master", release(), "not the latest master");
    git("reset", "--hard", "origin/master");
    git("checkout", "-b", "feat/other");
    refuses("another branch", release(), "not on master");
  } finally {
    deleteFolder(work);
  }
}

async function runCase(name, run) {
  try {
    await run();
  } catch (error) {
    check(`${name} runs to its end`, false, error.stack);
  }
}

await buildAppWhenOutdated();
const server = await startReleaseServer();
try {
  await runCase("the release script", async () => checkReleaseScript());
  await runCase("the failed backup", checkFailedBackup);
  await runCase("the update on the app", () =>
    withUpdatableApp({ name: "update", releasesUrl: server.releasesUrl, shotsDir: SHOTS }, async (app) => {
      await checkVisibility(app, server);
      await checkSourceApp(app, server);
      await checkOffline(app, server);
      await checkBadDownloads(app, server);
      await checkFullUpdate(app, server);
      const page = await checkUpdatedNotice(app, NEW_VERSION, "10-updated-idle");
      await checkUpdateWhenIdle(app, server, page);
      await checkUpdateNow(app, server);
    }),
  );
  await runCase("the daemon that does not stop", () => checkDaemonThatDoesNotStop(server));
} finally {
  await server.stop();
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
