import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-goal-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-goal-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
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
const createStartedTask = async (params) => {
  const task = await daemon("createTask", params);
  await daemon("startTasks", { taskIds: [task.id] });
  return task;
};

function callMcpTool(name, args) {
  const server = spawn("node", [join(ROOT, "packages", "mcp", "src", "main.ts")], { env: { ...process.env, AGENT_FLEET_PIPE: PIPE }, stdio: ["pipe", "pipe", "inherit"] });
  return new Promise((done) => {
    createInterface({ input: server.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== 2) return;
      server.stdin.end();
      done(message.result);
    });
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } } })}\n`);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })}\n`);
  });
}

async function waitForTask(taskId) {
  const deadline = Date.now() + 1_200_000;
  let task;
  while (Date.now() < deadline) {
    task = (await daemon("listTasks")).find((candidate) => candidate.id === taskId);
    const runs = (await daemon("listRuns")).filter((run) => run.taskId === taskId);
    const isGatherSettled = runs.every((run) => run.role !== "dev" || run.status !== "succeeded" || run.goalOutcome === "not-met" || ["merged", "needs-you"].includes(run.mergeState));
    if (["done", "failed", "rejected"].includes(task.stage) && isGatherSettled) return { task, runs };
    await sleep(3000);
  }
  throw new Error(`task ${taskId} did not settle (stage ${task?.stage})`);
}

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "calc");
mkdirSync(repo, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "master");
writeFileSync(join(repo, "calc.mjs"), "export function subtract(a, b) {\n  return a - b;\n}\n");
writeFileSync(
  join(repo, "calc.test.mjs"),
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add, subtract } from "./calc.mjs";\n\ntest("subtract", () => assert.equal(subtract(5, 3), 2));\ntest("add", () => assert.equal(add(2, 3), 5));\n',
);
writeFileSync(join(repo, ".gitignore"), ".claude/worktrees/\n");
git("add", "-A");
git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");

spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const project = await daemon("addProject", { repoPath: repo });
const calcDev = await daemon("saveAgent", {
  agent: { id: null, name: "Calc dev", role: "dev", model: null, skills: [], instructions: "", projectIds: [project.id], commandAllowlist: ["node --test"] },
});
log(`agent ${calcDev.name}: commands=${JSON.stringify(calcDev.commandAllowlist)} repos=${calcDev.projectIds.length}`);

const created = await callMcpTool("create_task", {
  repository: "calc",
  title: "Add an add() function",
  description: "calc.mjs exports subtract; the test also needs add(a, b) returning a + b.",
  goal: "`node --test` passes with 0 failures, shown by running it in this session.",
  goal_rounds: 5,
});
log(`MCP create_task -> isError=${created.isError} ${created.content[0].text.replace(/\s+/g, " ").slice(0, 160)}`);
const metTaskId = JSON.parse(created.content[0].text).taskId;

const impossible = await createStartedTask({
  homeProjectId: project.id,
  workflowId: null,
  title: "Impossible goal",
  description: "Make the tests pass.",
  goal: {
    condition: "`node --test` passes with 0 failures while calc.mjs and calc.test.mjs are both byte-for-byte unchanged from the start of this session, shown by running it in this session.",
    rounds: 2,
  },
  review: false,
});

for (const [label, taskId] of [["met", metTaskId], ["impossible", impossible.id]]) {
  const { task, runs } = await waitForTask(taskId);
  log(`${label}: workflow="${task.workflowName}" stage=${task.stage} reason=${task.failureReason ? task.failureReason.slice(0, 200) : null}`);
  for (const run of runs) {
    const events = await daemon("getRunEvents", { runId: run.id });
    const ranTests = events.filter((event) => event.kind === "tool-call" && event.toolName === "Bash").map((event) => /"command":"([^"]+)"/.exec(event.inputSummary)?.[1]);
    const denied = events.filter((event) => event.kind === "permission-denied").length;
    log(`  ${run.role} prompt="${run.prompt.slice(0, 60)}…" goal=${run.goalOutcome} feedback="${(run.goalFeedback ?? "").slice(0, 90)}" rounds=${run.goalFeedbackCount}/${run.goalRounds} bash=${JSON.stringify(ranTests)} denied=${denied} gather=${run.mergeState} worktree=${run.worktreePath && existsSync(run.worktreePath) ? "kept" : "removed"}`);
  }
}
const gatherBranch = git("branch", "--format=%(refname:short)").split("\n").find((branch) => branch.startsWith("fleet/"));
if (gatherBranch) {
  const testRun = spawn("node", ["--test"], { cwd: join(repo, ".claude", "worktrees", "fleet-gather") });
  let output = "";
  testRun.stdout.on("data", (chunk) => (output += chunk));
  await new Promise((done) => testRun.on("close", done));
  log(`node --test on ${gatherBranch}: ${output.split("\n").filter((line) => /^(#|ℹ) (pass|fail) /.test(line)).join(", ")}`);
}
log(`master untouched: ${git("status", "--porcelain") === ""}`);
await daemon("shutdown");
