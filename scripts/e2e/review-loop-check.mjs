import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-review-loop-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-reviewloop-${userInfo().username}`;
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
await daemon("addProject", { repoPath: repo });
const teamFile = join(WORK, "team.json");
writeFileSync(
  teamFile,
  JSON.stringify({
    version: 1,
    agents: [
      { id: "calc-dev", name: "Calc dev", role: "dev", model: "sonnet", skills: [], repositories: ["calc"], allowedCommands: ["node --test"], instructions: "Do exactly what the task asks and nothing more: no extra validation, no extra tests beyond the asked behaviour, unless a reviewer asks for them." },
      { id: "strict-reviewer", name: "Strict reviewer", role: "review", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "House rule: any division function must throw a RangeError when the divisor is 0, and a test must cover that. If either is missing, the verdict is blocking, with that as an Important finding. Otherwise judge normally." },
    ],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agent: "calc-dev" }, { role: "review", agent: "strict-reviewer" }] }],
    repositories: [{ name: "calc", reviewRounds: 3 }],
  }),
);
log(`team file: loaded=${Boolean((await daemon("setTeamFile", { path: teamFile })).loadedAt)}`);
const [project] = await daemon("listProjects");
const task = await createStartedTask({
  homeProjectId: project.id,
  title: "Add divide(a, b)",
  description: "Export divide(a, b) from calc.mjs returning a / b, with a test that divide(6, 3) is 2.",
  goal: { condition: "`node --test` passes with 0 failures, shown by running it in this session.", rounds: 4 },
  mode: { kind: "workflow", workflowId: "quick" },
  priority: "P2",
  risk: "low",
  dependsOn: [],
});

const seen = new Set();
const deadline = Date.now() + 1_200_000;
let current = task;
while (Date.now() < deadline) {
  current = (await daemon("listTasks")).find((candidate) => candidate.id === task.id);
  const marker = `${current.stage}#${current.reviewRound}#${current.reviewVerdict}`;
  if (!seen.has(marker)) {
    seen.add(marker);
    log(`stage=${current.stage} reviewRound=${current.reviewRound} verdict=${current.reviewVerdict}`);
  }
  const runs = (await daemon("listRuns")).filter((run) => run.taskId === task.id);
  if (["done", "failed"].includes(current.stage) && runs.every((run) => run.role !== "dev" || run.status !== "succeeded" || run.mergeState !== "waiting")) break;
  await sleep(3000);
}
await sleep(3000);
const runs = (await daemon("listRuns")).filter((run) => run.taskId === task.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
for (const run of runs) log(`  ${run.role.padEnd(6)} worktree=${run.worktreeName} status=${run.status} goal=${run.goalOutcome} gather=${run.mergeState} into=${run.mergedInto}`);
const devWorktrees = new Set(runs.filter((run) => run.role === "dev").map((run) => run.worktreeName));
log(`final stage=${current.stage} reason=${current.failureReason} · dev runs=${runs.filter((run) => run.role === "dev").length} sharing ${devWorktrees.size} worktree(s)`);
const documents = await daemon("getTaskDocuments", { taskId: task.id });
log(`proof.md:\n${documents.proof?.content ?? "(none)"}`);
const gathered = runs.find((run) => run.mergedInto)?.mergedInto;
if (gathered) log(`calc.mjs on ${gathered}:\n${git("show", `${gathered}:calc.mjs`)}`);
log(`first review excerpt: ${readFileSync(join(WORK, "data", "tasks", task.id, "review.md"), "utf8").split("\n").slice(0, 3).join(" | ")}`);
await daemon("shutdown");
