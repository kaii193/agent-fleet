import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";

const WORK = join(tmpdir(), "agent-fleet-issue-link-check");
const PIPE = `\\\\.\\pipe\\agent-fleet-issue-link-${userInfo().username}`;
const ROOT = resolve(import.meta.dirname, "..", "..");
const env = {
  ...process.env,
  AGENT_FLEET_DATA_DIR: join(WORK, "data"),
  AGENT_FLEET_PIPE: PIPE,
  AGENT_FLEET_MODEL: "sonnet",
  AGENT_FLEET_MAX_TURNS: "20",
  AGENT_FLEET_MAX_BUDGET_USD: "0.5",
  AGENT_FLEET_MAX_CONCURRENT: "2",
  AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const daemon = (method, params = {}) => requestDaemon(PIPE, method, params);
const createStartedTask = (params) => daemon("createTask", params);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

if (await isDaemonListening(PIPE)) {
  await daemon("shutdown");
  while (await isDaemonListening(PIPE)) await sleep(300);
}
rmSync(WORK, { recursive: true, force: true });
const repo = join(WORK, "calc");
mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, ".gitignore"), ".claude/worktrees/\n");
writeFileSync(join(repo, "calc.mjs"), "export function add(a, b) {\n  return a + b;\n}\n");
writeFileSync(
  join(repo, ".github", "workflows", "pr-validation.yml"),
  "name: PR validation\non:\n  pull_request:\n    branches: [main]\njobs:\n  issue-link:\n    runs-on: ubuntu-latest\n    steps:\n      - name: The PR body must link an issue\n        run: echo \"$BODY\" | grep -Eiq '(closes|fixes|refs) #[0-9]+'\n        env:\n          BODY: ${{ github.event.pull_request.body }}\n",
);
git(repo, "add", "-A");
git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");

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
      { id: "calc-dev", name: "Calc dev", role: "dev", model: "sonnet", skills: [], repositories: ["calc"], allowedCommands: [], instructions: "" },
    ],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agent: "calc-dev" }] }],
    riskWorkflows: { low: "quick", medium: "quick", high: "quick" },
  }),
);
log(`team file loaded=${Boolean((await daemon("setTeamFile", { path: teamFile })).loadedAt)}`);
const [project] = await daemon("listProjects");
const base = { homeProjectId: project.id, mode: { kind: "auto" }, dependsOn: [], goal: null, priority: "P2", risk: "low" };
const withoutIssue = await createStartedTask({ ...base, title: "Add subtract(a, b)", description: "Export subtract(a, b) from calc.mjs returning a - b." });
const withIssue = await createStartedTask({ ...base, title: "Add multiply(a, b)", description: "Export multiply(a, b) from calc.mjs returning a * b. Implements #7.", dependsOn: [withoutIssue.id] });
const held = await daemon("createTask", { ...base, title: "Add divide(a, b)", description: "Export divide(a, b) from calc.mjs returning a / b. Implements #8.", hold: true });
const names = { [withIssue.id]: "with #7 (after subtract)", [withoutIssue.id]: "without issue", [held.id]: "held #8" };
log(`created: ${withoutIssue.stage} / ${withIssue.stage} / ${held.stage}`);
const refusal = await daemon("createTask", { ...base, title: "Needs the held one", description: "Implements #9.", dependsOn: [held.id] }).then(() => "created", (error) => error.message);
log(`queued task depending on a held task: ${refusal}`);

const seen = {};
let heldStartedAt = 0;
const startedAt = Date.now();
const deadline = startedAt + 300_000;
const byId = async () => Object.fromEntries((await daemon("listTasks")).map((task) => [task.id, task]));
while (Date.now() < deadline) {
  const tasks = await byId();
  for (const task of Object.values(tasks)) {
    if (!names[task.id]) continue;
    const marker = `${task.stage}|${task.isChecked}`;
    if (seen[task.id] === marker) continue;
    seen[task.id] = marker;
    log(`${names[task.id]} -> ${task.stage}${task.stage === "backlog" ? (task.isChecked ? " (Ready)" : " (not checked)") : ""}${task.readinessNote ? ` · ${task.readinessNote}` : ""}`);
  }
  if (!heldStartedAt && Date.now() - startedAt > 15_000) {
    const heldRuns = (await daemon("listRuns")).filter((run) => run.taskId === held.id).length;
    log(`held after 15s: stage=${tasks[held.id].stage} runs=${heldRuns}`);
    await daemon("startTasks", { taskIds: [held.id] });
    heldStartedAt = Date.now();
    log("dragged held #8 to Queued (startTasks)");
  }
  const isSettled = (task) => ["done", "failed", "rejected"].includes(task.stage);
  const isWithoutDone = isSettled(tasks[withoutIssue.id]);
  const isWithReady = isSettled(tasks[withIssue.id]);
  const isHeldChecked = heldStartedAt > 0 && !["on-hold", "checking"].includes(tasks[held.id].stage) && !(tasks[held.id].stage === "backlog" && !tasks[held.id].isChecked);
  if (isWithoutDone && isWithReady && isHeldChecked) break;
  await sleep(2000);
}
const finalWithout = (await byId())[withoutIssue.id];
log(`without issue, never sent back: stage=${finalWithout.stage} issue linked=${/Refs #\d+/.test(finalWithout.description)} for a person=${JSON.stringify(finalWithout.personTodos)}`);
await daemon("shutdown");
