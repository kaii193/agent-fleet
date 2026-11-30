import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-parallel-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-parallel-${userInfo().username}`;
const DAEMON_MAIN = resolve(import.meta.dirname, "..", "..", "packages", "daemon", "src", "main.ts");
const SETTLED_MERGE_STATES = ["merged", "needs-you"];
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: "sonnet",
  AGENT_FLEET_MAX_TURNS: "20",
  AGENT_FLEET_MAX_BUDGET_USD: "1",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);

rmSync(WORK, { recursive: true, force: true });
const repoPath = join(WORK, "repo");
mkdirSync(repoPath, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repoPath, encoding: "utf8" }).trim();
git("init", "-q", "-b", "master");
writeFileSync(join(repoPath, "config.md"), "# Config\n\ntimeout: 30\nretries: 3\n");
writeFileSync(join(repoPath, ".gitignore"), ".claude/worktrees/\n");
git("add", "-A");
git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");

spawn("node", [DAEMON_MAIN], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const project = await daemon("addProject", { repoPath });

const [first, second] = await Promise.all([
  daemon("createRun", { projectId: project.id, prompt: "In config.md change the line `timeout: 30` to `timeout: 60`. Change nothing else." }),
  daemon("createRun", { projectId: project.id, prompt: "In config.md change the line `timeout: 30` to `timeout: 10` and add a line `log_level: debug` at the end. Change nothing else." }),
]);
log(`started A=${first.id.slice(0, 8)} B=${second.id.slice(0, 8)} in parallel`);

const deadline = Date.now() + 900_000;
let runs = [];
while (Date.now() < deadline) {
  runs = (await daemon("listRuns")).filter((run) => run.id === first.id || run.id === second.id);
  if (runs.every((run) => SETTLED_MERGE_STATES.includes(run.mergeState))) break;
  await sleep(3000);
}
const resolvers = (await daemon("listRuns")).filter((run) => run.resolvesRunId);
for (const run of [...runs, ...resolvers]) {
  const name = run.id === first.id ? "A" : run.id === second.id ? "B" : `resolver(${run.resolvesRunId.slice(0, 8)})`;
  log(`${name.padEnd(20)} ${run.status} gather=${run.mergeState} into=${run.mergedInto} worktree=${run.worktreePath ? "kept" : "removed"}`);
  if (run.mergeNote) log(`   note: ${run.mergeNote.replace(/\s+/g, " ").slice(0, 300)}`);
}
await sleep(2000);
const gatherBranch = git("branch", "--format=%(refname:short)").split("\n").find((branch) => branch.startsWith("fleet/"));
log(`gather branch ${gatherBranch}, config.md there:\n${git("show", `${gatherBranch}:config.md`)}`);
log(`history:\n${git("log", "--oneline", "--graph", gatherBranch)}`);
log(`worktrees left: ${git("worktree", "list")}`);
log(`master untouched: ${git("show", "master:config.md").includes("timeout: 30")} · status ${JSON.stringify(git("status", "--porcelain"))}`);
await daemon("shutdown");
