import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-backlog-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-backlog-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const env = { ...process.env, AGENT_FLEET_DATA_DIR: join(WORK, "data"), AGENT_FLEET_PIPE: PIPE, AGENT_FLEET_MODEL: "sonnet", AGENT_FLEET_MAX_TURNS: "30", AGENT_FLEET_MAX_BUDGET_USD: "1", AGENT_FLEET_MAX_CONCURRENT: "2", AGENT_FLEET_ISSUE_POLL_MINUTES: "0" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const createStartedTask = (params) => daemon("createTask", params);

function callMcp(name, args) {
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

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "calc");
mkdirSync(repo, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "master");
writeFileSync(join(repo, ".gitignore"), ".claude/worktrees/\n");
writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "calc", type: "module" }));
writeFileSync(join(repo, "calc.mjs"), "export function add(a, b) {\n  return a + b;\n}\n");
writeFileSync(join(repo, "calc.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./calc.mjs";\n\ntest("add", () => assert.equal(add(2, 3), 5));\n');
git("add", "-A");
git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");

spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
const project = await daemon("addProject", { repoPath: repo });
const teamFile = join(WORK, "team.json");
writeFileSync(
  teamFile,
  JSON.stringify({
    version: 1,
    agents: [
      { id: "supervisor", name: "Supervisor", role: "supervise", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "" },
      { id: "planner", name: "Planner", role: "plan", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "" },
      { id: "calc-dev", name: "Calc dev", role: "dev", model: "sonnet", skills: [], repositories: ["calc"], allowedCommands: ["node --test"], instructions: "" },
      { id: "reviewer", name: "Reviewer", role: "review", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "" },
    ],
    workflows: [
      { id: "quick", name: "Quick", steps: [{ role: "dev", agent: "calc-dev" }] },
      { id: "standard", name: "Standard", steps: [{ role: "plan", agent: "planner" }, { role: "dev", agent: "calc-dev" }] },
      { id: "high-risk", name: "High risk", steps: [{ role: "plan", agent: "planner", waitForApproval: true }, { role: "dev", agent: "calc-dev" }] },
    ],
  }),
);
log(`team file: ${JSON.stringify(await daemon("setTeamFile", { path: teamFile }))}`);

const base = { homeProjectId: project.id, mode: { kind: "auto" }, risk: null };
const vague = await createStartedTask({ ...base, title: "Make calc better", description: "Improve it.", goal: null, priority: "P0", dependsOn: [] });
const multiply = await createStartedTask({
  ...base,
  title: "Add multiply(a, b)",
  description: "Export multiply(a, b) from calc.mjs returning a * b, with a test in calc.test.mjs. Done when: node --test passes and the add test still passes.",
  goal: { condition: "`node --test` passes with 0 failures and includes a multiply test, shown by running it in this session.", rounds: 4 },
  priority: "P1",
  dependsOn: [],
});
const divide = await createStartedTask({
  ...base,
  title: "Add divide(a, b) next to multiply",
  description: "Export divide(a, b) from calc.mjs, placed right after multiply, throwing a RangeError when b is 0, with tests. Done when: node --test passes including divide and divide-by-zero tests.",
  goal: { condition: "`node --test` passes with 0 failures and includes divide and divide-by-zero tests, shown by running it in this session.", rounds: 4 },
  priority: "P2",
  dependsOn: [multiply.id],
});
const names = { [vague.id]: "T3 vague", [multiply.id]: "T1 multiply", [divide.id]: "T2 divide" };
log(`created: ${[vague, multiply, divide].map((task) => `${names[task.id]}=${task.stage}`).join(" ")}`);

const transitions = [];
const seen = {};
const deadline = Date.now() + 1_200_000;
let fixed = false;
while (Date.now() < deadline) {
  const tasks = (await daemon("listTasks")).filter((task) => names[task.id]);
  for (const task of tasks) {
    if (seen[task.id] !== task.stage) {
      seen[task.id] = task.stage;
      transitions.push(`${new Date().toISOString().slice(11, 19)} ${names[task.id]} -> ${task.stage}${task.stage === "needs-input" ? ` (${task.readinessNote})` : ""}${task.workflowName ? ` [${task.workflowName}, ${task.risk}]` : ""}`);
      log(transitions.at(-1));
    }
  }
  const byId = Object.fromEntries(tasks.map((task) => [task.id, task]));
  if (!fixed && byId[vague.id]?.stage === "needs-input") {
    fixed = true;
    const result = await callMcp("update_task", {
      task_id: vague.id.slice(0, 8),
      title: "Add a README for calc",
      description: "Add README.md describing the exported functions of calc.mjs (one line each) and how to run the tests (`node --test`). Docs only; do not change code. Done when: README.md exists and lists every export of calc.mjs.",
      goal: "README.md exists and names every function exported by calc.mjs, shown by reading both files in this session.",
      priority: "P3",
    });
    log(`MCP update_task -> isError=${result.isError} ${result.content[0].text.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  const isVagueSettled = fixed || ["done", "failed", "rejected"].includes(byId[vague.id]?.stage);
  if (isVagueSettled && tasks.every((task) => ["done", "failed", "rejected"].includes(task.stage))) break;
  await sleep(3000);
}
const final = (await daemon("listTasks")).filter((task) => names[task.id]);
for (const task of final) log(`final ${names[task.id]}: stage=${task.stage} workflow=${task.workflowName} risk=${task.risk} reason=${task.failureReason}`);
log(`vague task went through without asking a person: ${!transitions.some((line) => line.includes("T3 vague -> needs-input"))}`);
const t1Done = transitions.find((line) => line.includes("T1 multiply -> done"));
const t2Start = transitions.find((line) => line.includes("T2 divide -> checking") || line.includes("T2 divide -> developing"));
log(`T2 started after T1 finished: ${Boolean(t1Done && t2Start && t2Start.slice(0, 8) >= t1Done.slice(0, 8))} (T1 done ${t1Done?.slice(0, 8)}, T2 started ${t2Start?.slice(0, 8)})`);
await daemon("shutdown");
