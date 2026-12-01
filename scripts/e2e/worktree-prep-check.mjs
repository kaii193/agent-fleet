import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-prep-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-prep-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const env = { ...process.env, AGENT_FLEET_DATA_DIR: join(WORK, "data"), AGENT_FLEET_PIPE: PIPE, AGENT_FLEET_MODEL: "sonnet", AGENT_FLEET_MAX_TURNS: "30", AGENT_FLEET_MAX_BUDGET_USD: "1", AGENT_FLEET_ISSUE_POLL_MINUTES: "0" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const createStartedTask = async (params) => {
  const task = await daemon("createTask", params);
  await daemon("startTasks", { taskIds: [task.id] });
  return task;
};

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "app");
mkdirSync(join(repo, "node_modules", "greet"), { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "master");
writeFileSync(join(repo, ".gitignore"), "node_modules/\n.claude/worktrees/\n");
writeFileSync(join(repo, "node_modules", "greet", "package.json"), JSON.stringify({ name: "greet", type: "module", main: "index.js" }));
writeFileSync(join(repo, "node_modules", "greet", "index.js"), 'export default function greet() {\n  return "hi from shared deps";\n}\n');
writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "app", type: "module" }));
writeFileSync(join(repo, "app.mjs"), 'import greet from "greet";\n\nexport function hello() {\n  return greet();\n}\n');
writeFileSync(
  join(repo, "app.test.mjs"),
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport * as app from "./app.mjs";\n\ntest("hello", () => assert.equal(app.hello(), "hi from shared deps"));\ntest("shout", () => assert.equal(app.shout?.(), "HI FROM SHARED DEPS"));\n',
);
git("add", "-A");
git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
const depsBefore = readdirSync(join(repo, "node_modules", "greet")).length;

spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
await daemon("addProject", { repoPath: repo });
const teamFile = join(WORK, "team.json");
writeFileSync(
  teamFile,
  JSON.stringify({
    version: 1,
    agents: [{ id: "app-dev", name: "App dev", role: "dev", model: "sonnet", skills: [], repositories: ["app"], allowedCommands: ["node --test"], instructions: "" }],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agent: "app-dev" }] }],
    repositories: [{ name: "app", link: ["node_modules"] }],
  }),
);
const status = await daemon("setTeamFile", { path: teamFile });
log(`team file loaded=${Boolean(status.loadedAt)} error=${status.error}`);

const [project] = await daemon("listProjects");
const task = await createStartedTask({
  homeProjectId: project.id,
  workflowId: null,
  title: "Add shout()",
  description: "Add an exported function shout() to app.mjs that returns greet() in upper case. Do not change node_modules.",
  goal: { condition: "`node --test` passes with 0 failures, shown by running it in this session.", rounds: 4 },
  review: false,
});
let current = task;
const deadline = Date.now() + 600_000;
while (Date.now() < deadline) {
  current = (await daemon("listTasks")).find((candidate) => candidate.id === task.id);
  const runs = (await daemon("listRuns")).filter((run) => run.taskId === task.id);
  if (["done", "failed"].includes(current.stage) && runs.every((run) => run.goalOutcome === "not-met" || ["merged", "needs-you"].includes(run.mergeState))) break;
  await sleep(3000);
}
const [run] = (await daemon("listRuns")).filter((candidate) => candidate.taskId === task.id);
const events = await daemon("getRunEvents", { runId: run.id });
const commands = events.filter((event) => event.kind === "tool-call" && event.toolName === "Bash").map((event) => /"command":"([^"]+)"/.exec(event.inputSummary)?.[1]);
const results = events.filter((event) => event.kind === "tool-result" && /pass|fail/i.test(event.summary)).map((event) => event.summary.replace(/\s+/g, " ").slice(0, 120));
log(`task stage=${current.stage} goal=${run.goalOutcome} gather=${run.mergeState} into=${run.mergedInto} reason=${current.failureReason}`);
log(`commands=${JSON.stringify(commands)} denied=${events.filter((event) => event.kind === "permission-denied").length}`);
log(`test output: ${JSON.stringify(results.slice(-1))}`);
const changed = run.mergedInto ? git("diff", "--name-only", "master", run.mergedInto) : "";
log(`files changed on ${run.mergedInto}: ${JSON.stringify(changed)} · node_modules committed=${changed.includes("node_modules")}`);
log(`run worktree removed=${!readdirSync(join(repo, ".claude", "worktrees")).some((name) => name.startsWith("dev-"))} · shared deps intact=${readdirSync(join(repo, "node_modules", "greet")).length === depsBefore}`);
await daemon("shutdown");
