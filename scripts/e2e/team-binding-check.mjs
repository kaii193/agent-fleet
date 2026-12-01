import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-binding-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-binding-${userInfo().username}`;
const DAEMON_MAIN = resolve(import.meta.dirname, "..", "..", "packages", "daemon", "src", "main.ts");
const SHARED_SKILL = "gf-write-requirement";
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
const refusal = (promise) => promise.then(() => "ACCEPTED").catch((error) => error.message);

function makeRepo(name, files) {
  const path = join(WORK, name);
  mkdirSync(path, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
  writeFileSync(join(path, ".gitignore"), ".claude/worktrees/\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return path;
}

rmSync(WORK, { recursive: true, force: true });
const bePath = makeRepo("be", { "API.md": "# Backend API\n\n## GET /items\nReturns the list of items.\n" });
const fePath = makeRepo("fe", { "README.md": "# Frontend\n\nShows the items from the backend `GET /items`.\n" });
writeFileSync(join(WORK, "AGENTS.md"), "# Demo workspace\n- be owns the API, documented in API.md.\n- fe documents which backend endpoints it uses in README.md.\n- When the API changes, change be first, then fe.\n");

spawn("node", [DAEMON_MAIN], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const be = await daemon("addProject", { repoPath: bePath });
const fe = await daemon("addProject", { repoPath: fePath });
const names = { [be.id]: "be", [fe.id]: "fe" };
const workspace = await daemon("createWorkspace", { name: "Demo", rootPath: WORK });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: be.id, role: "backend", hint: "" });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: fe.id, role: "frontend", hint: "" });

const saved = await daemon("saveWorkspaceSkills", { workspaceId: workspace.id, skills: [SHARED_SKILL] });
log(`workspace shared skills: ${saved.sharedSkills}`);
log(`unknown shared skill refused: ${JSON.stringify(await refusal(daemon("saveWorkspaceSkills", { workspaceId: workspace.id, skills: ["no-such-skill"] })))}`);

await daemon("saveAgent", { agent: { id: null, name: "FE dev", role: "dev", model: "haiku", skills: [], instructions: "", projectIds: [fe.id], commandAllowlist: [] } });
log(`second dev for fe refused: ${JSON.stringify(await refusal(daemon("saveAgent", { agent: { id: null, name: "FE dev 2", role: "dev", model: null, skills: [], instructions: "", projectIds: [fe.id], commandAllowlist: [] } })))}`);
log(`reviewer bound to a repo refused: ${JSON.stringify(await refusal(daemon("saveAgent", { agent: { id: null, name: "R", role: "review", model: null, skills: [], instructions: "", projectIds: [be.id], commandAllowlist: [] } })))}`);

const agents = await daemon("listAgents");
const planner = agents.find((agent) => agent.role === "plan");
const developer = agents.find((agent) => agent.name === "Developer");
const workflow = await daemon("saveWorkflow", {
  workflow: {
    id: null,
    name: "Plan and develop",
    steps: [
      { role: "plan", agentId: planner.id, waitForApproval: false },
      { role: "dev", agentId: developer.id, waitForApproval: false },
    ],
  },
});
const task = await createStartedTask({
  homeProjectId: be.id,
  workflowId: workflow.id,
  title: "Add a GET /health endpoint",
  description: "Document a new GET /health endpoint in be/API.md (returns {status: 'ok'}), and list it in fe/README.md as an endpoint the frontend uses. Only documentation files change.",
});

const deadline = Date.now() + 1_200_000;
let current = task;
while (Date.now() < deadline && !["done", "failed"].includes(current.stage)) {
  await sleep(3000);
  current = (await daemon("listTasks")).find((candidate) => candidate.id === task.id);
}
log(`task stage=${current.stage} reason=${current.failureReason}`);
const agentNames = Object.fromEntries((await daemon("listAgents")).map((agent) => [agent.id, agent.name]));
for (const run of (await daemon("listRuns")).filter((candidate) => candidate.taskId === task.id)) {
  const events = await daemon("getRunEvents", { runId: run.id });
  const model = events.find((event) => event.kind === "session-started")?.model ?? "?";
  const skills = events.filter((event) => event.kind === "tool-call" && event.toolName === "Skill").map((event) => /"skill":"([^"]+)"/.exec(event.inputSummary)?.[1] ?? "?");
  log(`  ${run.role.padEnd(4)} ${names[run.projectId]} agent=${agentNames[run.agentId]} model=${model} skills=[${skills.join(",")}] ${run.status} gather=${run.mergeState}`);
}
console.log(`expect: fe dev by FE dev on haiku, be dev by Developer; every run invokes ${SHARED_SKILL}`);
await daemon("shutdown");
