import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-team-file-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-teamfile-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const TEAM_FILE = join(WORK, "method", "agent-fleet", "team.json");
const env = { ...process.env, AGENT_FLEET_DATA_DIR: join(WORK, "data"), AGENT_FLEET_PIPE: PIPE, AGENT_FLEET_CLAUDE: "agent-fleet-check-no-such-claude", AGENT_FLEET_ISSUE_POLL_MINUTES: "0" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const agentLine = async () => (await daemon("listAgents")).map((agent) => `${agent.id}:${agent.model ?? "default"}`).join(" ");

async function startDaemon() {
  spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
  for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
}
async function stopDaemon() {
  if (!(await isDaemonListening(PIPE))) return;
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
async function waitFor(description, check) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${description}`);
}

await stopDaemon();
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "web");
mkdirSync(repo, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "master"], { cwd: repo });
writeFileSync(join(repo, "README.md"), "# web\n");
execFileSync("git", ["add", "-A"], { cwd: repo });
execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init"], { cwd: repo });
writeFileSync(join(WORK, "AGENTS.md"), "# Old context at the workspace root\n");
mkdirSync(join(WORK, "method", "agent-fleet", "workspaces", "demo"), { recursive: true });
writeFileSync(join(WORK, "method", "agent-fleet", "workspaces", "demo", "AGENTS.md"), "# Demo context kept in git\n");

await startDaemon();
const project = await daemon("addProject", { repoPath: repo });
const workspace = await daemon("createWorkspace", { name: "Demo", rootPath: WORK });
await daemon("addWorkspaceRepo", { workspaceId: workspace.id, projectId: project.id, role: "frontend", hint: "" });
await daemon("saveAgent", { agent: { id: null, name: "Web dev", role: "dev", model: "haiku", skills: [], instructions: "", projectIds: [project.id], commandAllowlist: ["pnpm test"] } });

const exported = await daemon("setTeamFile", { path: TEAM_FILE });
const file = JSON.parse(readFileSync(TEAM_FILE, "utf8"));
log(`1 export: loaded=${Boolean(exported.loadedAt)} error=${exported.error} agents=${file.agents.map((agent) => agent.id).join(",")} workflows=${file.workflows.map((workflow) => workflow.id).join(",")} webdev repos=${JSON.stringify(file.agents.find((agent) => agent.id === "web-dev").repositories)}`);
log(`  daemon agents now: ${await agentLine()}`);

file.agents.find((agent) => agent.id === "planner").model = "opus";
file.agents.find((agent) => agent.id === "web-dev").allowedCommands = ["pnpm test", "*"];
file.workspaces = [{ name: "Demo", context: "workspaces/demo/AGENTS.md", sharedSkills: ["gf-start-coding"], claudeMdExcludes: ["~/.claude/CLAUDE.md"] }];
writeFileSync(TEAM_FILE, `${JSON.stringify(file, null, 2)}\n`);
const reloaded = await waitFor("external edit to load", async () => ((await daemon("listAgents")).find((agent) => agent.id === "planner")?.model === "opus" ? await agentLine() : null));
const context = await daemon("getWorkspaceContext", { workspaceId: workspace.id });
log(`2 hand edit picked up: ${reloaded}`);
log(`  workspace context now from: ${context.path} -> "${context.content.trim()}" · shared skills=${(await daemon("listWorkspaces"))[0].sharedSkills} · claudeMdExcludes=${JSON.stringify((await daemon("listWorkspaces"))[0].claudeMdExcludes)}`);

const broken = JSON.parse(readFileSync(TEAM_FILE, "utf8"));
broken.agents[0].skills = ["no-such-skill"];
broken.agents[0].model = "fable";
writeFileSync(TEAM_FILE, `${JSON.stringify(broken, null, 2)}\n`);
const status = await waitFor("error status", async () => (await daemon("getTeamFile")).error);
log(`3 broken file: error="${status}" · team kept: ${await agentLine()}`);
writeFileSync(TEAM_FILE, `${JSON.stringify(file, null, 2)}\n`);
await waitFor("fixed file to load", async () => !(await daemon("getTeamFile")).error);

const webDev = (await daemon("listAgents")).find((agent) => agent.id === "web-dev");
await daemon("saveAgent", { agent: { ...webDev, model: "sonnet" } });
const afterSave = JSON.parse(readFileSync(TEAM_FILE, "utf8")).agents.find((agent) => agent.id === "web-dev");
log(`4 saved in the app -> file says web-dev model=${afterSave.model} commands=${JSON.stringify(afterSave.allowedCommands)} · workspace claudeMdExcludes=${JSON.stringify(JSON.parse(readFileSync(TEAM_FILE, "utf8")).workspaces[0].claudeMdExcludes)}`);

await stopDaemon();
await startDaemon();
const afterRestart = await daemon("getTeamFile");
log(`5 after restart: path=${afterRestart.path === TEAM_FILE} loaded=${Boolean(afterRestart.loadedAt)} agents=${await agentLine()} claudeMdExcludes=${JSON.stringify((await daemon("listWorkspaces"))[0].claudeMdExcludes)}`);
log(`6 context after restart: ${(await daemon("getWorkspaceContext", { workspaceId: workspace.id })).path}`);
await stopDaemon();
