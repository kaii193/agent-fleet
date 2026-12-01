import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-storage-check");
const DATA = join(WORK, "data");
const PIPE = `\\\\.\\pipe\\agent-fleet-storage-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: DATA,
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_CLAUDE: "agent-fleet-storage-check-no-such-claude",
  AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
  AGENT_FLEET_SWEEP_MINUTES: "0",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const worktreeCount = (repo) => git(repo, "worktree", "list").split("\n").length - 1;
const fleetBranches = (repo) => git(repo, "branch", "--list", "worktree-*").split("\n").filter(Boolean).length;

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "demo");
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, ".gitignore"), ".claude/worktrees/\nnode_modules/\n");
writeFileSync(join(repo, "README.md"), "demo\n");
mkdirSync(join(repo, "node_modules", "left-pad"), { recursive: true });
writeFileSync(join(repo, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
git(repo, "add", "-A");
git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");

spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const project = await daemon("addProject", { repoPath: repo });
const teamFile = join(WORK, "team.json");
writeFileSync(
  teamFile,
  JSON.stringify({
    version: 1,
    agents: [{ id: "demo-dev", name: "Demo dev", role: "dev", model: "sonnet", skills: [], repositories: ["demo"], allowedCommands: [], instructions: "" }],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agent: "demo-dev" }] }],
    repositories: [{ name: "demo", link: ["node_modules"] }],
  }),
);
log(`team file loaded=${Boolean((await daemon("setTeamFile", { path: teamFile })).loadedAt)}`);
const base = { homeProjectId: project.id, goal: null, mode: { kind: "auto" }, priority: "P2", risk: "low", targetBranch: null, dependsOn: [] };

const failing = await daemon("createTask", { ...base, title: "Fails right after its worktree is made", description: "x" });
await daemon("startTasks", { taskIds: [failing.id] });
let task = failing;
for (let attempt = 0; attempt < 60 && task.stage !== "failed"; attempt++) {
  await sleep(500);
  task = (await daemon("listTasks")).find((candidate) => candidate.id === failing.id);
}
const runs = (await daemon("listRuns")).filter((run) => run.taskId === failing.id);
log(`task -> ${task.stage}: ${task.failureReason}`);
log(`runs=${runs.length} worktrees in repo=${worktreeCount(repo)} worktree branches=${fleetBranches(repo)} run logs=${readdirSync(join(DATA, "runs")).length} task folder=${existsSync(join(DATA, "tasks", failing.id))}`);

const usage = await daemon("getStorageUsage");
log(`usage: finished=${usage.finishedTaskCount} leftoverWorktrees=${usage.leftoverWorktreeCount} runLogBytes=${usage.runLogBytes} taskFileBytes=${usage.taskFileBytes}`);

const cleared = await daemon("clearStorage", { target: "leftover-worktrees" });
log(`clear leftover-worktrees -> removed=${cleared.removed} · worktrees in repo=${worktreeCount(repo)} worktree branches=${fleetBranches(repo)} · leftover now=${(await daemon("getStorageUsage")).leftoverWorktreeCount}`);

const finished = await daemon("clearStorage", { target: "finished-tasks" });
log(`clear finished-tasks -> removed=${finished.removed} skipped=${JSON.stringify(finished.skipped)} · worktrees in repo=${worktreeCount(repo)} · tasks=${(await daemon("listTasks")).length} runs=${(await daemon("listRuns")).length} run logs=${readdirSync(join(DATA, "runs")).length} task folder=${existsSync(join(DATA, "tasks", failing.id))}`);
log(`main checkout untouched: ${git(repo, "status", "--porcelain") === "" ? "clean" : git(repo, "status", "--porcelain")} · README=${existsSync(join(repo, "README.md"))} · node_modules/left-pad/index.js=${existsSync(join(repo, "node_modules", "left-pad", "index.js"))}`);
await daemon("shutdown");
