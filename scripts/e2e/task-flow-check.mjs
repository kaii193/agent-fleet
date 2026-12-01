import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-task-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-task-${userInfo().username}`;
const DAEMON_MAIN = resolve(import.meta.dirname, "..", "..", "packages", "daemon", "src", "main.ts");
const TASK_TIMEOUT_MS = 1_500_000;
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: "sonnet",
  AGENT_FLEET_MAX_TURNS: "40",
  AGENT_FLEET_MAX_BUDGET_USD: "2",
  AGENT_FLEET_MAX_CONCURRENT: "3",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const createStartedTask = async (params) => {
  const task = await daemon("createTask", params);
  await daemon("startTasks", { taskIds: [task.id] });
  return task;
};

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

async function waitForStage(taskId, stages) {
  const deadline = Date.now() + TASK_TIMEOUT_MS;
  let task;
  while (Date.now() < deadline) {
    task = (await daemon("listTasks")).find((candidate) => candidate.id === taskId);
    if (stages.includes(task?.stage)) return task;
    await sleep(3000);
  }
  throw new Error(`task ${taskId} stuck at ${task?.stage}`);
}

async function describeRuns(label, taskId, names) {
  for (const run of (await daemon("listRuns")).filter((candidate) => candidate.taskId === taskId)) {
    const events = await daemon("getRunEvents", { runId: run.id });
    const model = events.find((event) => event.kind === "session-started")?.model ?? "?";
    const skills = events.filter((event) => event.kind === "tool-call" && event.toolName === "Skill").map((event) => event.inputSummary);
    log(`  ${label} ${run.role.padEnd(6)} ${names[run.projectId]} ${run.status} model=${model} skills=[${skills.join(",")}] gather=${run.mergeState} worktree=${run.worktreePath ? "kept" : "removed"}`);
  }
}

rmSync(WORK, { recursive: true, force: true });
const be = makeRepo("be", { "API.md": "# Backend API\n\n## GET /items\nReturns the list of items.\n" });
const fe = makeRepo("fe", { "README.md": "# Frontend\n\nShows the items from the backend `GET /items`.\n" });
writeFileSync(join(WORK, "AGENTS.md"), "# Demo workspace\n- be owns the API, documented in API.md.\n- fe documents which backend endpoints it uses in README.md.\n- When the API changes, change be first, then fe.\n");

spawn("node", [DAEMON_MAIN], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const beProject = await daemon("addProject", { repoPath: be.path });
const feProject = await daemon("addProject", { repoPath: fe.path });
const names = { [beProject.id]: "be", [feProject.id]: "fe" };
const workspace = await daemon("createWorkspace", { name: "Demo", rootPath: WORK });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: beProject.id, role: "backend", hint: "" });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: feProject.id, role: "frontend", hint: "" });

const skills = await daemon("listSkills");
log(`skills installed: ${skills.length}; default agents: ${(await daemon("listAgents")).map((agent) => `${agent.name}(${agent.role}:${agent.skills})`).join(", ")}`);
const [standard] = await daemon("listWorkflows");
log(`default workflow "${standard.name}": ${standard.steps.map((step) => `${step.role}${step.waitForApproval ? "*" : ""}`).join(" > ")}`);

const fastDev = await daemon("saveAgent", { agent: { id: null, name: "Fast dev", role: "dev", model: "haiku", skills: [], instructions: "Keep changes minimal.", projectIds: [], commandAllowlist: [] } });
const strictReviewer = await daemon("saveAgent", { agent: { id: null, name: "Strict reviewer", role: "review", model: null, skills: ["gf-review-diff"], instructions: "", projectIds: [], commandAllowlist: [] } });
const quick = await daemon("saveWorkflow", {
  workflow: {
    id: null,
    name: "Develop and review",
    steps: [
      { role: "dev", agentId: fastDev.id, waitForApproval: false },
      { role: "review", agentId: strictReviewer.id, waitForApproval: true },
    ],
  },
});
const invalid = await daemon("saveWorkflow", { workflow: { id: null, name: "Bad", steps: [{ role: "review", agentId: strictReviewer.id, waitForApproval: false }] } }).catch((error) => error.message);
log(`review-only workflow rejected: ${JSON.stringify(invalid)}`);

const standardTask = await createStartedTask({
  homeProjectId: beProject.id,
  workflowId: standard.id,
  title: "Add a GET /health endpoint",
  description: "Document a new GET /health endpoint in be/API.md (returns {status: 'ok'}), and list it in fe/README.md as an endpoint the frontend uses. Only documentation files change.",
});
const quickTask = await createStartedTask({
  homeProjectId: feProject.id,
  workflowId: quick.id,
  title: "Add a contact line",
  description: "Add the line `Contact: support@example.invalid` at the end of README.md.",
});

const planned = await waitForStage(standardTask.id, ["awaiting-approval", "failed"]);
log(`standard after plan: stage=${planned.stage} step=${planned.stepIndex} order=${JSON.stringify(planned.repoOrder.map((step) => step.map((id) => names[id])))} reason=${planned.failureReason}`);
if (planned.stage === "awaiting-approval") await daemon("approveTask", { taskId: standardTask.id });

const quickReviewed = await waitForStage(quickTask.id, ["awaiting-approval", "failed"]);
log(`quick after review: stage=${quickReviewed.stage} step=${quickReviewed.stepIndex} verdict=${quickReviewed.reviewVerdict} reason=${quickReviewed.failureReason}`);
if (quickReviewed.stage === "awaiting-approval") {
  const changes = await daemon("requestTaskChanges", { taskId: quickTask.id, note: "x" }).catch((error) => error.message);
  log(`quick request changes on a review refused: ${JSON.stringify(changes)}`);
  await daemon("rejectTask", { taskId: quickTask.id });
}

let standardAfter = await waitForStage(standardTask.id, ["done", "awaiting-approval", "failed"]);
log(`standard after review: stage=${standardAfter.stage} step=${standardAfter.stepIndex} verdict=${standardAfter.reviewVerdict} reason=${standardAfter.failureReason}`);
if (standardAfter.stage === "awaiting-approval") {
  await daemon("approveTask", { taskId: standardTask.id });
  standardAfter = await waitForStage(standardTask.id, ["done", "failed"]);
  log(`standard after approving the review: stage=${standardAfter.stage}`);
}
await sleep(3000);

await describeRuns("standard", standardTask.id, names);
await describeRuns("quick   ", quickTask.id, names);
const finalQuick = (await daemon("listTasks")).find((task) => task.id === quickTask.id);
log(`quick final stage=${finalQuick.stage}`);
for (const repo of [be, fe]) {
  const branches = repo.git("branch", "--format=%(refname:short)").split("\n");
  const gatherBranch = branches.find((branch) => branch.startsWith("fleet/"));
  const changed = gatherBranch ? repo.git("diff", "--stat", "master", gatherBranch).split("\n").slice(-1)[0] : "no gather branch";
  log(`${repo.path.endsWith("be") ? "be" : "fe"}: ${changed} · contact line gathered=${gatherBranch ? repo.git("show", `${gatherBranch}:${repo.path.endsWith("be") ? "API.md" : "README.md"}`).includes("Contact:") : false} · master clean=${repo.git("status", "--porcelain") === ""}`);
}
await daemon("shutdown");
