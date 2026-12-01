import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-issue-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-issues-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const READ_ONLY_REMOTE = process.argv[2] ?? "https://github.com/Go-Find-VN/mvp.git";
const LABEL = process.argv[3] ?? "design-change";
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_CLAUDE: "agent-fleet-check-no-such-claude",
  AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);

async function startDaemon() {
  spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
  for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
}

async function stopDaemon() {
  if (!(await isDaemonListening(PIPE))) return;
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}

function makeRepo(name, remote) {
  const path = join(WORK, name);
  mkdirSync(path, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  writeFileSync(join(path, "README.md"), `# ${name}\n`);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  if (remote) git("remote", "add", "origin", remote);
  return path;
}

const issueTasks = async (projectId) => (await daemon("listTasks")).filter((task) => task.homeProjectId === projectId && task.source);

await stopDaemon();
rmSync(WORK, { recursive: true, force: true });
const mirror = makeRepo("issues-mirror", READ_ONLY_REMOTE);
const offline = makeRepo("no-remote", null);
await startDaemon();

const mirrorProject = await daemon("addProject", { repoPath: mirror });
const offlineProject = await daemon("addProject", { repoPath: offline });
const [workflow] = await daemon("listWorkflows");
log(`unknown workflow refused: ${await daemon("saveIssueSource", { source: { projectId: mirrorProject.id, label: LABEL, workflowId: "nope", isEnabled: true } }).then(() => "ACCEPTED", (error) => error.message)}`);
log(`empty label refused: ${await daemon("saveIssueSource", { source: { projectId: mirrorProject.id, label: "  ", workflowId: workflow.id, isEnabled: true } }).then(() => "ACCEPTED", (error) => error.message)}`);
await daemon("saveIssueSource", { source: { projectId: mirrorProject.id, label: LABEL, workflowId: workflow.id, isEnabled: true } });
await daemon("saveIssueSource", { source: { projectId: offlineProject.id, label: LABEL, workflowId: workflow.id, isEnabled: true } });

const first = await daemon("pollIssueSource", { projectId: mirrorProject.id });
const afterFirst = await issueTasks(mirrorProject.id);
log(`poll 1: imported=${first.importedCount} error=${first.lastError} tasks=${afterFirst.length}`);
for (const task of afterFirst) log(`   ${task.title.slice(0, 80)} | ${task.source.url} | workflow=${task.workflowName} | body has issue link=${task.description.includes(task.source.url)}`);

const second = await daemon("pollIssueSource", { projectId: mirrorProject.id });
log(`poll 2: imported=${second.importedCount} tasks=${(await issueTasks(mirrorProject.id)).length} (no duplicates expected)`);

await stopDaemon();
await startDaemon();
const sources = await daemon("listIssueSources");
const third = await daemon("pollIssueSource", { projectId: mirrorProject.id });
log(`after restart: sources=${sources.length} poll 3 imported=${third.importedCount} tasks=${(await issueTasks(mirrorProject.id)).length}`);

const offlinePoll = await daemon("pollIssueSource", { projectId: offlineProject.id });
log(`no-remote repo: error=${JSON.stringify(offlinePoll.lastError)} tasks=${(await issueTasks(offlineProject.id)).length} daemon alive=${await isDaemonListening(PIPE)}`);
log(`daemon info: ${JSON.stringify(await daemon("getDaemonInfo")).slice(0, 120)}`);
await stopDaemon();
