import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-landing-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-landing-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const BARE = join(WORK, "origin.git");
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: "sonnet",
  AGENT_FLEET_MAX_TURNS: "30",
  AGENT_FLEET_MAX_BUDGET_USD: "1",
  AGENT_FLEET_MAX_CONCURRENT: "2",
  AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
  AGENT_FLEET_GH: join(ROOT, "scripts", "e2e", "fake-gh.mjs"),
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const createStartedTask = async (params) => {
  const task = await daemon("createTask", params);
  await daemon("startTasks", { taskIds: [task.id] });
  return task;
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
git(WORK, "init", "-q", "--bare", "-b", "main", BARE);
const seed = join(WORK, "seed");
mkdirSync(seed);
git(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n");
writeFileSync(join(seed, "package.json"), JSON.stringify({ name: "calc", type: "module" }));
writeFileSync(join(seed, "calc.mjs"), "export function add(a, b) {\n  return a + b;\n}\n");
writeFileSync(join(seed, "calc.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./calc.mjs";\n\ntest("add", () => assert.equal(add(2, 3), 5));\n');
git(seed, "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
git(seed, "remote", "add", "origin", BARE);
git(seed, "push", "-q", "origin", "main");
git(seed, "push", "-q", "origin", "main:dev");
const repo = join(WORK, "calc");
git(WORK, "clone", "-q", BARE, repo);
writeFileSync(join(repo, "CLAUDE.md"), "# calc\nPR titles must follow Conventional Commits with scope `calc`, e.g. `feat(calc): add x`.\n");

spawn("node", [join(ROOT, "packages", "daemon", "src", "main.ts")], { env, detached: true, stdio: "ignore" }).unref();
for (let attempt = 0; attempt < 50 && !(await isDaemonListening(PIPE)); attempt++) await sleep(200);
await daemon("addProject", { repoPath: repo });
const teamFile = join(WORK, "team.json");
writeFileSync(
  teamFile,
  JSON.stringify({
    version: 1,
    agents: [
      { id: "supervisor", name: "Supervisor", role: "supervise", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "" },
      { id: "planner", name: "Planner", role: "plan", model: "sonnet", skills: [], repositories: [], allowedCommands: [], instructions: "" },
      { id: "calc-dev", name: "Calc dev", role: "dev", model: "sonnet", skills: [], repositories: ["calc"], allowedCommands: ["node --test"], instructions: "" },
    ],
    workflows: [
      { id: "quick", name: "Quick", steps: [{ role: "dev", agent: "calc-dev" }] },
      { id: "standard", name: "Standard", steps: [{ role: "plan", agent: "planner" }, { role: "dev", agent: "calc-dev" }] },
      { id: "high-risk", name: "High risk", steps: [{ role: "plan", agent: "planner", waitForApproval: true }, { role: "dev", agent: "calc-dev" }] },
    ],
    repositories: [{ name: "calc", landing: "pr", targetBranch: "main", allowedTargetBranches: ["dev"], mergeMethod: "squash" }],
  }),
);
log(`team file loaded=${Boolean((await daemon("setTeamFile", { path: teamFile })).loadedAt)}`);
const [project] = await daemon("listProjects");
const base = { homeProjectId: project.id, mode: { kind: "auto" }, dependsOn: [] };
const isHighRiskOnly = process.argv.includes("--high-risk-only");
const t1 = isHighRiskOnly ? null : await createStartedTask({
  ...base,
  title: "Add multiply(a, b)",
  description: "Export multiply(a, b) from calc.mjs returning a * b, with a test. Part of #42. Done when node --test passes.",
  goal: { condition: "`node --test` passes with 0 failures and includes a multiply test, shown by running it in this session.", rounds: 4 },
  priority: "P1",
  risk: "low",
});
const t2 = isHighRiskOnly ? null : await createStartedTask({
  ...base,
  title: "Add square(a) built on multiply",
  description: "Export square(a) from calc.mjs implemented by calling multiply(a, a), with a test. Done when node --test passes.",
  goal: { condition: "`node --test` passes with 0 failures and includes a square test, shown by running it in this session.", rounds: 4 },
  priority: "P2",
  risk: "low",
  dependsOn: [t1?.id ?? ""],
});
const t3 = await createStartedTask({
  ...base,
  title: "Rename add to sum",
  description: "Rename the exported add function to sum in calc.mjs and update the tests. This changes the public API. Done when node --test passes and no export named add remains.",
  goal: { condition: "`node --test` passes with 0 failures, and calc.mjs exports sum and no add, shown in this session.", rounds: 4 },
  priority: "P3",
  risk: "high",
  targetBranch: "dev",
});
try {
  await createStartedTask({ ...base, title: "Bad branch", description: "x", goal: null, priority: "P3", risk: "low", targetBranch: "release" });
  log("UNEXPECTED: a task targeting release was accepted");
} catch (error) {
  log(`target branch release refused: ${error.message}`);
}
const t4 = isHighRiskOnly ? null : await createStartedTask({
  ...base,
  title: "Add negate(a)",
  description: "Export negate(a) from calc.mjs returning -a, with a test. Done when node --test passes.",
  goal: { condition: "`node --test` passes with 0 failures and includes a negate test, shown by running it in this session.", rounds: 4 },
  priority: "P1",
  risk: "low",
});
const t5 = isHighRiskOnly ? null : await createStartedTask({
  ...base,
  title: "Add abs(a) built on negate",
  description: "Export abs(a) from calc.mjs using negate for negative numbers, with a test. Done when node --test passes.",
  goal: { condition: "`node --test` passes with 0 failures and includes an abs test, shown by running it in this session.", rounds: 4 },
  priority: "P1",
  risk: "low",
  dependsOn: [t4?.id ?? ""],
});
const names = Object.fromEntries([[t1?.id, "T1 multiply"], [t2?.id, "T2 square"], [t3.id, "T3 rename (high)"], [t4?.id, "T4 negate (PR closed)"], [t5?.id, "T5 abs (needs T4)"]].filter(([id]) => id));
const closedByHand = new Set();
const closeByHand = (prUrl, who) => {
  const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8"));
  const pr = ledger.find((candidate) => prUrl.endsWith(`/pr/${candidate.number}`));
  pr.state = "CLOSED";
  writeFileSync(join(WORK, "fake-prs.json"), JSON.stringify(ledger, null, 2));
  closedByHand.add(prUrl);
  log(`closed ${who}'s PR without merging (as the person): ${prUrl}`);
};

const seen = {};
let approvedT3 = false;
let t1DoneAt = 0;
const mergedByHand = new Set();
const deadline = Date.now() + 1_500_000;
const mergeByHand = (prUrl, who) => {
  const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8"));
  const pr = ledger.find((candidate) => prUrl.endsWith(`/pr/${candidate.number}`));
  pr.humanApproved = true;
  writeFileSync(join(WORK, "fake-prs.json"), JSON.stringify(ledger, null, 2));
  mergedByHand.add(prUrl);
  log(`merged ${who}'s PR by hand (as the person): ${prUrl} -> ${pr.base}`);
};
while (Date.now() < deadline) {
  const tasks = (await daemon("listTasks")).filter((task) => names[task.id]);
  for (const task of tasks) {
    const marker = `${task.stage}|${task.landings.map((landing) => landing.state).join(",")}`;
    if (seen[task.id] !== marker) {
      seen[task.id] = marker;
      const landing = task.landings[0];
      log(`${names[task.id]} -> ${task.stage}${task.stage === "needs-input" ? ` (${task.readinessNote})` : ""}${task.commitTitle ? ` · commit="${task.commitTitle}"` : ""}${landing ? ` · ${landing.branch} ${landing.state} autoMerge=${landing.autoMerge} ${landing.prUrl} ${landing.note ?? ""}` : ""}${task.failureReason ? ` · ${task.failureReason}` : ""}`);
    }
  }
  const byId = Object.fromEntries(tasks.map((task) => [task.id, task]));
  if (!approvedT3 && byId[t3.id]?.stage === "awaiting-approval") {
    approvedT3 = true;
    await daemon("approveTask", { taskId: t3.id });
    log("approved T3's plan (as the person)");
  }
  const t1Task = t1 && byId[t1.id];
  if (t1Task?.stage === "done" && t1Task.landings[0]?.state === "open" && !mergedByHand.has(t1Task.landings[0].prUrl)) {
    if (!t1DoneAt) t1DoneAt = Date.now();
    if (Date.now() - t1DoneAt > 30_000) {
      log(`T1 done with its PR open for 30s; T2 stage meanwhile: ${byId[t2.id].stage}`);
      mergeByHand(t1Task.landings[0].prUrl, "T1");
    }
  }
  for (const task of tasks) {
    const open = task.landings.find((landing) => landing.state === "open");
    if (task.id === t4?.id && task.stage === "done" && open && !closedByHand.has(open.prUrl)) closeByHand(open.prUrl, names[task.id]);
    else if (task.id !== t1?.id && task.id !== t4?.id && task.stage === "done" && open && !mergedByHand.has(open.prUrl)) mergeByHand(open.prUrl, names[task.id]);
  }
  const isSettled = (task) =>
    ["failed", "rejected", "needs-input"].includes(task.stage) ||
    (task.stage === "done" && task.landings.every((landing) => landing.state !== "open")) ||
    (task.id === t5?.id && task.stage === "backlog" && byId[t4.id]?.stage === "failed");
  if (tasks.every(isSettled)) break;
  await sleep(3000);
}
const check = join(WORK, "check");
git(WORK, "clone", "-q", BARE, check);
log(`origin/main log:\n${git(check, "log", "--oneline", "main")}`);
log(`origin/dev log:\n${git(check, "log", "--oneline", "origin/dev")}`);
log(`calc.mjs on origin/main:\n${readFileSync(join(check, "calc.mjs"), "utf8")}`);
const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8"));
for (const pr of ledger) log(`PR #${pr.number} ${pr.head} -> ${pr.base} "${pr.title}" state=${pr.state} autoMerge=${pr.autoMerge} body starts: ${pr.body.split("\n").slice(0, 3).join(" | ")}`);
log(`run worktrees left: ${existsSync(join(repo, ".claude", "worktrees")) ? execFileSync("git", ["worktree", "list"], { cwd: repo, encoding: "utf8" }).trim().split("\n").length - 1 : 0}`);
await daemon("shutdown");
