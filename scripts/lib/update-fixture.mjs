import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_DIR, DAEMON_ENTRY, deleteFolder, freePort, isolatedEnvironment, openPage, sleep, waitForExit, waitUntil } from "./app-harness.mjs";
import { isDaemonListening, requestDaemon } from "./daemon-client.mjs";

const E2E_DIR = resolve(import.meta.dirname, "..", "e2e");
const NOTES = "## New\n\n- The board opens **faster**\n- Tasks show who closed them\n\n## Fixed\n\n- A task no longer starts twice";
const INSTALLER_CONTENT = Buffer.from("fake installer content ".repeat(40_000));
const VIEWPORT = { width: 1280, height: 860 };

export const hashOf = (content) => createHash("sha256").update(content).digest("hex");
export const installerNameOf = (version) => `Agent-Fleet-Setup-${version}.exe`;

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function startReleaseServer() {
  const state = { releases: [], isFailing: false, listRequests: 0, downloads: [], sendsOnlyPart: false, gate: Promise.resolve() };
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const sendFile = async (response) => {
    response.writeHead(200, { "content-length": INSTALLER_CONTENT.length });
    const half = INSTALLER_CONTENT.length / 2;
    response.write(INSTALLER_CONTENT.subarray(0, half));
    await state.gate;
    if (state.sendsOnlyPart) {
      setTimeout(() => response.destroy(), 200);
      return;
    }
    response.end(INSTALLER_CONTENT.subarray(half), () => state.downloads.push(new Date().toISOString()));
  };
  const answer = async (request, response) => {
    if (request.url === "/releases") {
      state.listRequests += 1;
      response.writeHead(state.isFailing ? 500 : 200, { "content-type": "application/json" });
      response.end(state.isFailing ? "{}" : JSON.stringify(state.releases));
      return;
    }
    if (request.url.startsWith("/download/")) {
      response.writeHead(302, { location: `/files/${request.url.split("/").at(-1)}` }).end();
      return;
    }
    await sendFile(response);
  };
  let server = null;
  const start = async () => {
    server = createServer((request, response) => void answer(request, response));
    await new Promise((done) => server.listen(port, "127.0.0.1", done));
  };
  const stop = async () => {
    if (!server) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    server = null;
  };
  const releaseOf = (version, { draft = false, prerelease = false, ...asset } = {}) => ({
    tag_name: `v${version}`,
    draft,
    prerelease,
    body: NOTES,
    assets: [{ name: installerNameOf(version), size: INSTALLER_CONTENT.length, digest: `sha256:${hashOf(INSTALLER_CONTENT)}`, browser_download_url: `${origin}/download/v${version}/${installerNameOf(version)}`, ...asset }],
  });
  await start();
  return { state, start, stop, releaseOf, releasesUrl: `${origin}/releases` };
}

function createShop(repoPath) {
  mkdirSync(repoPath, { recursive: true });
  writeFileSync(join(repoPath, "README.md"), "# Shop\n");
  const git = (...args) => execFileSync("git", ["-c", "user.name=Update check", "-c", "user.email=update-check@example.invalid", ...args], { cwd: repoPath, stdio: "ignore" });
  git("init", "--initial-branch=main");
  git("add", "README.md");
  git("commit", "-m", "chore: start");
}

export function createState(projects) {
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  const antiStuck = { handoverGate: false, requireProofFiles: false, codeReview: false };
  const settingsOf = ({ id }) => ({ projectId: id, linkPaths: [], setupCommands: [], gates: [], reviewRounds: 1, landing: "local", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck });
  return {
    workspaces: [],
    projects,
    runs: [],
    tasks: [],
    agents: [{ ...agent, id: "dev", name: "Dev", role: "dev" }, { ...agent, id: "reviewer", name: "Reviewer", role: "review" }],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] }],
    repositorySettings: projects.map(settingsOf),
  };
}

export function agentEnvironment(work) {
  const fakeDir = join(work, "fake-agent");
  mkdirSync(fakeDir, { recursive: true });
  return { AGENT_FLEET_CLAUDE: join(E2E_DIR, "fake-agent.mjs"), AGENT_FLEET_FAKE_AGENT_DIR: fakeDir, AGENT_FLEET_AUTO_GATHER: "0" };
}

export function createAgentControl(work) {
  const fakeDir = join(work, "fake-agent");
  const readStarts = () => (existsSync(join(fakeDir, "starts.jsonl")) ? readFileSync(join(fakeDir, "starts.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return {
    startsOf: (title) => readStarts().filter((start) => start.title === title).length,
    letFinish: (title) => writeFileSync(join(fakeDir, `finish-${title}`), ""),
  };
}

export function createTask(request, title) {
  return request("createTask", {
    homeProjectId: "shop",
    title,
    description: `Change the shop.\n\nDone when:\n- ${title} is written`,
    goal: null,
    mode: { kind: "workflow", workflowId: "quick" },
    priority: "P2",
    risk: "low",
    dependsOn: [],
    targetBranch: null,
    parentId: null,
    integrationBranch: null,
  });
}

export async function withUpdatableApp({ name, releasesUrl, shotsDir }, use) {
  const work = mkdtempSync(join(tmpdir(), `agent-fleet-${name}-`));
  const dataDir = join(work, "data");
  const userData = join(work, "user-data");
  const pipe = `\\\\.\\pipe\\agent-fleet-${name}-${process.pid}`;
  const installerLog = join(work, "installer.jsonl");
  const daemonPids = new Set();
  const projects = [{ id: "shop", name: "shop", repoPath: join(work, "shop") }];
  let session = null;
  for (const directory of [dataDir, shotsDir]) mkdirSync(directory, { recursive: true });
  createShop(projects[0].repoPath);
  writeFileSync(join(dataDir, "state.json"), JSON.stringify(createState(projects)));
  const agentSettings = agentEnvironment(work);
  const daemon = (method, params = {}) => requestDaemon(pipe, method, params);

  const rememberDaemon = async () => {
    const { daemonPid } = await daemon("getUpdateReadiness");
    daemonPids.add(daemonPid);
    writeFileSync(`${installerLog}.daemon-pid`, String(daemonPid));
    return daemonPid;
  };
  const openApp = async ({ version, isInstalled = true, connectTo = pipe }) => {
    const port = await freePort();
    const environment = isolatedEnvironment(dataDir, connectTo, {
      ...agentSettings,
      AGENT_FLEET_FAKE_INSTALLER_LOG: installerLog,
      AGENT_FLEET_UPDATE_TEST_API: releasesUrl,
      AGENT_FLEET_UPDATE_TEST_VERSION: version,
      ...(isInstalled && { AGENT_FLEET_UPDATE_TEST_INSTALLER: join(E2E_DIR, "fake-update-installer.mjs") }),
    });
    const electron = createRequire(join(APP_DIR, "package.json"))("electron");
    const switches = [`--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
    const process_ = spawn(electron, [APP_DIR, ...switches], { env: environment, stdio: "ignore" });
    session = { process: process_, page: null };
    session.page = await openPage(port, shotsDir);
    const { page } = session;
    await waitUntil("daemon connected", async () => (await page.text("connection-status")) === "daemon connected", 40_000);
    await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
    await waitUntil("the daemon to listen", () => isDaemonListening(pipe));
    await rememberDaemon();
    return page;
  };
  const startDaemon = () => {
    const started = spawn(process.execPath, [DAEMON_ENTRY], { env: isolatedEnvironment(dataDir, pipe, agentSettings), stdio: "ignore" });
    daemonPids.add(started.pid);
  };
  const waitForAppExit = async () => {
    const hasExited = await waitForExit(session.process);
    session.page.close();
    if (hasExited) session = null;
    return hasExited;
  };
  const closeApp = async () => {
    if (!session) return;
    session.page?.quitApp();
    if (await waitForExit(session.process)) {
      session.page?.close();
      session = null;
      return;
    }
    session.process.kill();
    session = null;
  };
  try {
    await use({
      work,
      dataDir,
      pipe,
      daemon,
      startDaemon,
      openApp,
      closeApp,
      waitForAppExit,
      rememberDaemon,
      agents: createAgentControl(work),
      installerCalls: () => (existsSync(installerLog) ? readFileSync(installerLog, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
      downloadedFiles: () => (existsSync(join(userData, "updates")) ? readdirSync(join(userData, "updates")) : []),
    });
  } finally {
    if (session) {
      session.page?.close();
      session.process.kill();
      await waitForExit(session.process);
    }
    if (await isDaemonListening(pipe).catch(() => false)) await rememberDaemon().catch(() => undefined);
    await daemon("shutdown").catch(() => undefined);
    await waitUntil("the daemon to exit", () => ![...daemonPids].some(isAlive), 15_000).catch(() => {
      for (const pid of daemonPids) if (isAlive(pid)) process.kill(pid);
    });
    await sleep(500);
    deleteFolder(work);
  }
}
