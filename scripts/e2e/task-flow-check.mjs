import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-task-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-task-${userInfo().username}`;
const DAEMON_MAIN = resolve(import.meta.dirname, "..", "..", "packages", "daemon", "src", "main.ts");
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: "sonnet",
  AGENT_FLEET_MAX_TURNS: "40",
  AGENT_FLEET_MAX_BUDGET_USD: "2",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);

function makeRepo(name, files) {
  const path = join(WORK, name);
  mkdirSync(path, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
  writeFileSync(join(path, ".gitignore"), ".claude/worktrees/\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return { path, git };
}

async function waitForStage(taskId, stages, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let task;
  while (Date.now() < deadline) {
    task = (await daemon("listTasks")).find((candidate) => candidate.id === taskId);
    if (stages.includes(task?.stage)) return task;
    await sleep(3000);
  }
  throw new Error(`task stuck at ${task?.stage}`);
}

rmSync(WORK, { recursive: true, force: true });
const be = makeRepo("be", { "API.md": "# Backend API\n\n## GET /items\nReturns the list of items.\n" });
const fe = makeRepo("fe", { "README.md": "# Frontend\n\nShows the items from the backend `GET /items`.\n" });
writeFileSync(join(WORK, "AGENTS.md"), "# Demo workspace\n- be owns the API, documented in API.md.\n- fe documents which backend endpoints it uses in README.md.\n- When the API changes, change be first, then fe.\n");

spawn("node", [DAEMON_MAIN], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const beProject = await daemon("addProject", { repoPath: be.path });
const feProject = await daemon("addProject", { repoPath: fe.path });
const workspace = await daemon("createWorkspace", { name: "Demo", rootPath: WORK });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: beProject.id, role: "backend", hint: "" });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: feProject.id, role: "frontend", hint: "" });

const task = await daemon("createTask", {
  homeProjectId: beProject.id,
  title: "Add a GET /health endpoint",
  description: "Document a new GET /health endpoint in be/API.md (returns {status: 'ok'}), and list it in fe/README.md as an endpoint the frontend uses. Only documentation files change.",
});
log(`task ${task.id.slice(0, 8)} created, stage=${task.stage}`);

const planned = await waitForStage(task.id, ["awaiting-approval", "failed"], 900_000);
log(`after planning: stage=${planned.stage} order=${JSON.stringify(planned.repoOrder.map((step) => step.map((id) => (id === beProject.id ? "be" : id === feProject.id ? "fe" : id))))} reason=${planned.failureReason}`);
if (planned.stage === "failed") process.exit(1);
const documents = await daemon("getTaskDocuments", { taskId: task.id });
log(`plan file ${documents.plan?.path} (${documents.plan?.content.split("\n").length} lines), first lines:\n${documents.plan?.content.split("\n").slice(0, 6).join("\n")}`);

await daemon("approveTask", { taskId: task.id });
const finished = await waitForStage(task.id, ["done", "failed"], 1_500_000);
log(`after approval: stage=${finished.stage} reason=${finished.failureReason}`);
for (const run of (await daemon("listRuns")).filter((candidate) => candidate.taskId === task.id)) {
  log(`  ${run.role.padEnd(7)} ${run.projectId === beProject.id ? "be" : "fe"} ${run.status} cost=$${run.totalCostUsd?.toFixed(3)} gather=${run.mergeState} into=${run.mergedInto} worktree=${run.worktreePath ? "kept" : "removed"}`);
}
const finalDocuments = await daemon("getTaskDocuments", { taskId: task.id });
log(`review (${finalDocuments.review?.content.split("\n").length ?? 0} lines):\n${finalDocuments.review?.content.split("\n").slice(0, 12).join("\n")}`);
await sleep(3000);
for (const repo of [be, fe]) {
  const branches = repo.git("branch", "--format=%(refname:short)");
  const gatherBranch = branches.split("\n").find((branch) => branch.startsWith("fleet/"));
  log(`${repo.path.endsWith("be") ? "be" : "fe"} branches: ${branches.split("\n").join(", ")}`);
  if (gatherBranch) log(`   ${gatherBranch} changed: ${repo.git("diff", "--stat", "master", gatherBranch).split("\n").slice(-1)[0]}`);
  log(`   worktrees: ${repo.git("worktree", "list").split("\n").length} · master status: ${JSON.stringify(repo.git("status", "--porcelain"))}`);
}
log(`be API.md on gather branch mentions /health: ${readFileSync(join(be.path, ".claude", "worktrees", "fleet-gather", "API.md"), "utf8").includes("/health")}`);
log(`fe README.md on gather branch mentions /health: ${readFileSync(join(fe.path, ".claude", "worktrees", "fleet-gather", "README.md"), "utf8").includes("/health")}`);
await daemon("shutdown");
