import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Run, Task } from "@agent-fleet/shared";
import { buildDaemonPipePath } from "../../packages/shared/src/index.ts";
import { isolatedEnvironment, sleep, waitForExit, waitUntil } from "../lib/app-harness.mjs";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const DAEMON_ENTRY = join(ROOT, "packages", "daemon", "src", "main.ts");
const FAKE_CLAUDE = join(import.meta.dirname, "fake-resumable-claude.mjs");
const AS_PERSON = ["-c", "user.name=Resume check", "-c", "user.email=resume-check@example.invalid"];
const ALL_ROLES = ["plan", "dev", "review"];
const STEP_TIMEOUT_MS = 40_000;
const REAL_STEP_TIMEOUT_MS = 240_000;
const REAL_COMMAND_SECONDS = 45;
const DOWNTIME_MS = 6_000;
const TIME_TOLERANCE_MS = 2_500;
const COST_BEFORE_USD = 0.1;
const COST_AFTER_USD = 0.15;
const WINDOWS_SYSTEM_PID = 4;
const NOTHING_STARTS_MS = 5_000;
const INTERRUPTION_WORDS = ["cut you off", "current state of the worktree", "last command", "Then continue the task from where you were"];
const REAL_WORDS = ["marigold", "saffron", "juniper", "cobalt", "tamarind", "larkspur", "obsidian", "periwinkle"];

interface AgentStart {
  title: string;
  role: string;
  pid: number;
  childPid: number | null;
  cwd: string;
  session: string;
  resumed: string | null;
  isRefused: boolean;
  prompt: string;
  livingBefore: number[];
  draftBefore: string | null;
  at: number;
}

interface Lifetime {
  cwd: string;
  title: string;
  from: number;
  until: number;
}

interface FleetOptions {
  environment?: Record<string, string>;
  roles?: readonly string[];
}

interface TaskOptions {
  stopsInEveryStep?: boolean;
  goal?: string;
  description?: string;
}

const results: boolean[] = [];
function check(name: string, passed: boolean, detail = ""): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function endIfAlive(pid: number | null): void {
  if (pid && isAlive(pid)) process.kill(pid);
}

function createRepository(repoPath: string): void {
  mkdirSync(repoPath, { recursive: true });
  writeFileSync(join(repoPath, "README.md"), "# Shop\n");
  writeFileSync(join(repoPath, ".gitignore"), ".claude/worktrees/\n");
  const git = (...args: string[]) => execFileSync("git", [...AS_PERSON, ...args], { cwd: repoPath, stdio: "ignore" });
  git("init", "--initial-branch=main");
  git("add", "-A");
  git("commit", "-m", "chore: start");
}

function createState(repoPath: string, roles: readonly string[]) {
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  const step = (role: string) => ({ role, agentId: role, waitForApproval: false });
  return {
    workspaces: [],
    projects: [{ id: "shop", name: "shop", repoPath }],
    runs: [],
    tasks: [],
    agents: roles.map((role) => ({ ...agent, id: role, name: role, role })),
    workflows: [{ id: "full", name: "Full", steps: roles.map(step) }],
    repositorySettings: [{ projectId: "shop", linkPaths: [], setupCommands: [], gates: [], reviewRounds: 3, landing: "local", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: { handoverGate: false, requireProofFiles: false, codeReview: false } }],
  };
}

async function openFleet(name: string, { environment = {}, roles = ALL_ROLES }: FleetOptions) {
  const work = mkdtempSync(join(tmpdir(), `agent-fleet-resume-${name}-`));
  const dataDir = join(work, "data");
  const fakeDir = join(work, "fake");
  const repoPath = join(work, "shop");
  const pipe = `\\\\.\\pipe\\agent-fleet-resume-${name}-${process.pid}`;
  if (pipe === buildDaemonPipePath(userInfo().username)) throw new Error("This check never runs on the pipe of the live fleet");
  for (const directory of [dataDir, fakeDir]) mkdirSync(directory, { recursive: true });
  createRepository(repoPath);
  const statePath = join(dataDir, "state.json");
  writeFileSync(statePath, JSON.stringify(createState(repoPath, roles)));
  const env = isolatedEnvironment(dataDir, pipe, { AGENT_FLEET_CLAUDE: FAKE_CLAUDE, AGENT_FLEET_FAKE_AGENT_DIR: fakeDir, AGENT_FLEET_AUTO_GATHER: "0", AGENT_FLEET_MAX_CONCURRENT: "6", ...environment });
  let daemon: ChildProcess | null = null;

  const request = (method: string, params = {}) => requestDaemon(pipe, method, params);
  const start = async () => {
    daemon = spawn(process.execPath, [DAEMON_ENTRY], { env, stdio: "ignore", windowsHide: true });
    await waitUntil(`the ${name} daemon`, () => isDaemonListening(pipe), STEP_TIMEOUT_MS);
  };
  const shutDown = async () => {
    if (!daemon) return;
    await request("shutdown").catch(() => undefined);
    if (!(await waitForExit(daemon))) daemon.kill();
    daemon = null;
  };
  const kill = async () => {
    daemon?.kill("SIGKILL");
    if (daemon) await waitForExit(daemon);
    daemon = null;
  };
  const startsPath = join(fakeDir, "starts.jsonl");
  const allStarts = (): AgentStart[] => (existsSync(startsPath) ? readFileSync(startsPath, "utf8").trim().split("\n") : []).map((line) => JSON.parse(line) as AgentStart);
  const starts = (title: string, role = "dev"): AgentStart[] => allStarts().filter((entry) => entry.title === title && entry.role === role);
  const startOf = async (title: string, count: number, role = "dev"): Promise<AgentStart> => {
    await waitUntil(`start ${count} of the ${role} agent of ${title}`, () => starts(title, role).length >= count, STEP_TIMEOUT_MS);
    const entry = starts(title, role)[count - 1];
    if (!entry) throw new Error(`Start ${count} of ${title} is gone`);
    return entry;
  };
  const lifetimeIn = (name: string): Lifetime => {
    const [agent = "{}", ...signs] = readFileSync(join(fakeDir, name), "utf8").split("\n").slice(0, -1);
    return { ...(JSON.parse(agent) as Pick<Lifetime, "title" | "cwd">), from: Number(signs[0]), until: Number(signs.at(-1)) };
  };
  const lifetimes = (title: string): Lifetime[] =>
    readdirSync(fakeDir)
      .filter((name) => name.startsWith("alive-"))
      .map(lifetimeIn)
      .filter((agent) => agent.title === title)
      .sort((left, right) => left.from - right.from);
  const tasks = (): Promise<Task[]> => request("listTasks");
  const task = async (title: string): Promise<Task> => {
    const found = (await tasks()).find((candidate) => candidate.title === title);
    if (!found) throw new Error(`Task ${title} is gone`);
    return found;
  };
  const runs = async (title: string, role = "dev"): Promise<Run[]> => {
    const { id } = await task(title);
    return ((await request("listRuns")) as Run[]).filter((run) => run.taskId === id && run.role === role).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  };
  const savedState = (): { runs: Run[]; tasks: Task[] } => JSON.parse(readFileSync(statePath, "utf8"));
  const changeSavedRuns = (patch: Partial<Run>) => {
    const state = savedState();
    writeFileSync(statePath, JSON.stringify({ ...state, runs: state.runs.map((run) => ({ ...run, ...patch })) }));
  };
  const sessionSaved = (session: string) => waitUntil(`session ${session} to be saved`, () => savedState().runs.some((run) => run.sessionId === session), STEP_TIMEOUT_MS);
  const setFlag = (flag: string) => writeFileSync(join(fakeDir, flag), "");
  const clearFlag = (flag: string) => rmSync(join(fakeDir, flag), { force: true });
  const createTask = (title: string, { stopsInEveryStep = false, goal, description }: TaskOptions = {}): Promise<Task> => {
    if (!stopsInEveryStep) for (const flag of [`finish-plan-${title}`, `finish-review-${title}`, `clear-${title}`]) setFlag(flag);
    return request("createTask", {
      homeProjectId: "shop",
      title,
      description: description ?? "Change the shop.\n\nDone when:\n- The change is there",
      goal: goal ? { condition: goal, rounds: 5 } : null,
      mode: { kind: "workflow", workflowId: "full" },
      priority: "P2",
      risk: "low",
      dependsOn: [],
      targetBranch: null,
      parentId: null,
      integrationBranch: null,
    });
  };
  const stageOf = (title: string, stage: Task["stage"]) => waitUntil(`${title} to be ${stage}`, async () => (await task(title)).stage === stage, STEP_TIMEOUT_MS);
  const close = async () => {
    await shutDown();
    for (const { pid, childPid } of allStarts()) [pid, childPid].forEach(endIfAlive);
    await deleteTemporaryFolder(work);
  };
  await start();
  return { work, dataDir, fakeDir, repoPath, request, start, shutDown, kill, allStarts, starts, lifetimes, startOf, task, runs, savedState, changeSavedRuns, sessionSaved, setFlag, clearFlag, createTask, stageOf, close };
}

type Fleet = Awaited<ReturnType<typeof openFleet>>;

async function withFleet(name: string, use: (fleet: Fleet) => Promise<void>, options: FleetOptions = {}): Promise<void> {
  console.log(`\n== ${name}`);
  const fleet = await openFleet(name, options);
  try {
    await use(fleet);
  } catch (error) {
    check(`${name}: the scenario ran to its end`, false, error instanceof Error ? error.message : String(error));
    const log = join(fleet.dataDir, "daemon.log");
    if (existsSync(log)) console.log(readFileSync(log, "utf8").split("\n").slice(-15).join("\n"));
    const { tasks, runs } = fleet.savedState();
    for (const { title, stage, failureReason } of tasks) console.log(`   ${title}: ${stage} ${failureReason ?? ""}`);
    for (const { role, status, failureReason, lastActivity } of runs) console.log(`   ${role} run: ${status} ${failureReason ?? lastActivity ?? ""}`);
  } finally {
    await fleet.close();
  }
}

async function deleteWorktree(fleet: Fleet, path: string): Promise<void> {
  for (const { cwd, childPid } of fleet.allStarts()) if (cwd === path) endIfAlive(childPid);
  await waitUntil(`${path} to be deleted`, () => {
    try {
      rmSync(path, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }, STEP_TIMEOUT_MS);
}

const uncommittedIn = (worktree: string): string => execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }).trim();
const isCost = (actual: number | null | undefined, expected: number): boolean => Math.abs((actual ?? 0) - expected) < 1e-9;
const usd = (cost: number | null | undefined): string => (cost == null ? "nothing" : `${cost.toFixed(4)} USD`);
const secondsOf = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const hasInterruptionNote = (prompt: string): boolean => INTERRUPTION_WORDS.every((words) => prompt.includes(words));

async function checkCodeStep(fleet: Fleet): Promise<void> {
  fleet.setFlag("spend-code");
  await fleet.createTask("code", { goal: "code.txt is in the worktree" });
  const first = await fleet.startOf("code", 1);
  await fleet.sessionSaved(first.session);
  await waitUntil("the cost so far", async () => (await fleet.runs("code"))[0]?.totalCostUsd, STEP_TIMEOUT_MS);
  const before = await fleet.task("code");
  const [runBefore] = await fleet.runs("code");
  await fleet.shutDown();
  const stoppedAt = Date.now();
  await sleep(DOWNTIME_MS);
  await fleet.start();
  const second = await fleet.startOf("code", 2);
  const downMs = second.at - stoppedAt;
  await waitUntil("the resumed session", async () => (await fleet.runs("code"))[0]?.status === "running", STEP_TIMEOUT_MS);
  const [resumedRun, ...otherRuns] = await fleet.runs("code");
  check("1 code step: the same session goes on", second.resumed === first.session && resumedRun?.sessionId === first.session && otherRuns.length === 0, `--resume ${second.resumed}, on the same run (${otherRuns.length} new runs)`);
  check("2 code step: in the same worktree", second.cwd === first.cwd, basename(second.cwd));
  check("3 code step: the uncommitted file is intact", second.draftBefore === `half done by ${first.session}\n` && uncommittedIn(second.cwd).includes("draft-code.txt"), `"${second.draftBefore?.trim()}", git status: ${uncommittedIn(second.cwd)}`);
  check("14 the resumed agent is told it was cut off, to look at the worktree and to check its last command", hasInterruptionNote(second.prompt) && second.prompt.startsWith(first.prompt) && first.prompt.startsWith("/goal "), "its goal is sent again, followed by the note");
  console.log(`   the message the resumed agent received:\n   | ${second.prompt.replaceAll("\n", "\n   | ")}`);
  const after = await fleet.task("code");
  check("11 rounds unchanged in a first round", after.spent.rounds === before.spent.rounds && after.reviewRound === before.reviewRound, `${before.spent.rounds} before, ${after.spent.rounds} after the restart`);
  await sleep(1_000);
  fleet.setFlag("finish-dev-code");
  await fleet.stageOf("code", "done");
  const finishedAt = Date.now();
  const [finished] = await fleet.runs("code");
  const { spent } = await fleet.task("code");
  const workedMs = stoppedAt - first.at + (finishedAt - second.at);
  console.log(`   cost: ${usd(runBefore?.totalCostUsd)} counted before the restart, where the agent had reported no total yet; the resumed agent reported only its own ${usd(COST_AFTER_USD)}; run ${usd(finished?.totalCostUsd)}, task ${usd(spent.costUsd)} · worked about ${secondsOf(workedMs)}, daemon off about ${secondsOf(downMs)}, counted ${secondsOf(spent.activeMs)}`);
  const isTimeRight = Math.abs(spent.activeMs - workedMs) < TIME_TOLERANCE_MS && spent.activeMs >= stoppedAt - first.at && downMs > TIME_TOLERANCE_MS * 2;
  check("13 cost and time cover the parts before and after, without the downtime", isCost(runBefore?.totalCostUsd, COST_BEFORE_USD) && isCost(finished?.totalCostUsd, COST_BEFORE_USD + COST_AFTER_USD) && isCost(spent.costUsd, COST_BEFORE_USD + COST_AFTER_USD) && isTimeRight);
}

async function checkPlanAndReview(fleet: Fleet): Promise<void> {
  const interruptAndCompare = async (role: string, count: number) => {
    const first = await fleet.startOf("steps", count, role);
    await fleet.sessionSaved(first.session);
    const before = await fleet.task("steps");
    await fleet.shutDown();
    await fleet.start();
    const second = await fleet.startOf("steps", count + 1, role);
    await waitUntil("the task to go on", async () => (await fleet.task("steps")).stage === before.stage, STEP_TIMEOUT_MS);
    return { isSame: second.resumed === first.session && second.cwd === first.cwd && !second.isRefused, first, before, after: await fleet.task("steps"), second };
  };
  await fleet.createTask("steps", { stopsInEveryStep: true });
  const plan = await interruptAndCompare("plan", 1);
  check("4 plan step resumed in its session", plan.isSame && plan.after.planRunIds.length === 1 && hasInterruptionNote(plan.second.prompt), `--resume ${plan.second.resumed}, stage ${plan.after.stage}`);
  fleet.setFlag("finish-dev-steps");
  fleet.setFlag("finish-plan-steps");
  const review = await interruptAndCompare("review", 1);
  check("5 review step resumed in its session", review.isSame && review.after.reviewRunId === review.before.reviewRunId && hasInterruptionNote(review.second.prompt), `--resume ${review.second.resumed}, stage ${review.after.stage}`);
  fleet.clearFlag("finish-dev-steps");
  fleet.setFlag("finish-review-steps");
  const fix = await interruptAndCompare("dev", 2);
  check("11 rounds unchanged in a fix round", fix.isSame && fix.after.spent.rounds === fix.before.spent.rounds && fix.after.reviewRound === fix.before.reviewRound, `${fix.before.spent.rounds} before, ${fix.after.spent.rounds} after the restart; review round ${fix.before.reviewRound} and ${fix.after.reviewRound}`);
  await fleet.shutDown();
  await deleteWorktree(fleet, fix.second.cwd);
  await fleet.start();
  const restored = await fleet.startOf("steps", 4);
  const hasEarlierWork = existsSync(join(restored.cwd, "steps.txt"));
  const rounds = (await fleet.task("steps")).spent.rounds;
  check("8 lost worktree in a fix round: the new one holds the code of the last finished round", restored.resumed === null && hasEarlierWork && restored.cwd !== fix.second.cwd && rounds === fix.before.spent.rounds, `steps.txt of round 1 ${hasEarlierWork ? "is there" : "is missing"}, rounds ${rounds}`);
  fleet.setFlag("clear-steps");
  fleet.setFlag("finish-dev-steps");
  await fleet.stageOf("steps", "done");
  check("the task that was cut off in every step ends done", true);
}

async function checkKilledDaemon(fleet: Fleet): Promise<void> {
  fleet.setFlag("spend-killed");
  await fleet.createTask("killed");
  const first = await fleet.startOf("killed", 1);
  await fleet.sessionSaved(first.session);
  await waitUntil("the cost so far to be saved", () => fleet.savedState().runs.some((run) => run.totalCostUsd), STEP_TIMEOUT_MS);
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { cwd: first.cwd, stdio: "ignore", windowsHide: true });
  const oldPids = [first.pid, first.childPid ?? 0];
  await fleet.kill();
  const survived = oldPids.every(isAlive);
  try {
    await fleet.start();
    const second = await fleet.startOf("killed", 2);
    await sleep(1_000);
    await fleet.shutDown();
    const agents = fleet.lifetimes("killed").filter((agent) => agent.cwd === first.cwd);
    const [oldAgent, newAgent] = agents;
    const gapMs = oldAgent && newAgent ? newAgent.from - oldAgent.until : -1;
    const isUnrelatedAlive = unrelated.pid !== undefined && isAlive(unrelated.pid);
    check(
      "6 killed daemon: the old agent and its detached child are gone before the resume, never two agents in one worktree, an unrelated process stays",
      survived && second.livingBefore.length === 0 && second.resumed === first.session && second.cwd === first.cwd && agents.length === 2 && gapMs > 0 && isUnrelatedAlive,
      `after the kill agent ${first.pid} and child ${first.childPid} ${survived ? "were alive" : "were NOT both alive"}; alive when the resumed agent started: ${second.livingBefore.length}; ${agents.length} agents ran in the worktree, the second ${gapMs} ms after the last sign of life of the first; unrelated process ${unrelated.pid} in the same folder ${isUnrelatedAlive ? "alive" : "GONE"}`,
    );
  } finally {
    unrelated.kill();
  }
  await fleet.start();
  fleet.setFlag("finish-dev-killed");
  await fleet.stageOf("killed", "done");
  const { spent } = await fleet.task("killed");
  check("13 cost after a sudden kill and a second restart covers all three parts", isCost(spent.costUsd, COST_BEFORE_USD + 2 * COST_AFTER_USD), `task ${usd(spent.costUsd)}`);
}

async function checkReusedProcessNumber(fleet: Fleet): Promise<void> {
  await fleet.createTask("reused-number");
  const first = await fleet.startOf("reused-number", 1);
  await fleet.sessionSaved(first.session);
  await waitUntil("the process number to be saved", () => fleet.savedState().runs.some((run) => run.pid), STEP_TIMEOUT_MS);
  await fleet.kill();
  const recordedPid = fleet.savedState().runs.find((run) => run.sessionId === first.session)?.pid;
  fleet.changeSavedRuns({ pid: WINDOWS_SYSTEM_PID });
  let access = "allowed";
  try {
    process.kill(WINDOWS_SYSTEM_PID, 0);
  } catch (error) {
    access = error instanceof Error && "code" in error ? String(error.code) : String(error);
  }
  const restartedAt = Date.now();
  await fleet.start();
  const second = await fleet.startOf("reused-number", 2);
  await waitUntil("the run to be going", async () => (await fleet.runs("reused-number"))[0]?.status === "running", STEP_TIMEOUT_MS);
  const [run, ...others] = await fleet.runs("reused-number");
  check(
    "6 the number of the old agent now belongs to a system process: the agent is resumed instead of waiting for that process to end",
    access === "EPERM" && second.resumed === first.session && second.cwd === first.cwd && others.length === 0 && run?.failureReason === null,
    `recorded process ${recordedPid} replaced by ${WINDOWS_SYSTEM_PID} (System, opening it gives ${access}); resumed ${secondsOf(second.at - restartedAt)} after the daemon was started again`,
  );
}

async function checkWhatCannotResume(fleet: Fleet): Promise<void> {
  const titles = ["lost-session", "lost-worktree", "refused", "often"];
  for (const title of titles) await fleet.createTask(title);
  const firsts = Object.fromEntries(await Promise.all(titles.map(async (title) => [title, await fleet.startOf(title, 1)] as const)));
  await Promise.all(titles.map((title) => fleet.sessionSaved(firsts[title]?.session ?? "")));
  await fleet.shutDown();
  const lostWorktree = firsts["lost-worktree"]?.cwd ?? "";
  unlinkSync(join(fleet.fakeDir, "sessions", `${firsts["lost-session"]?.session}.json`));
  await deleteWorktree(fleet, lostWorktree);
  fleet.setFlag("refuse-resume-refused");
  await fleet.start();

  const checkRestarted = async (name: string, title: string, reason: RegExp, { startCount, keepsWork }: { startCount: number; keepsWork: boolean }) => {
    const fresh = await fleet.startOf(title, startCount);
    const [old, replacement, ...others] = await fleet.runs(title);
    const { spent, stage } = await fleet.task(title);
    const isWorkRight = keepsWork ? fresh.cwd === firsts[title]?.cwd && fresh.draftBefore === `half done by ${firsts[title]?.session}\n` : fresh.cwd !== firsts[title]?.cwd && fresh.draftBefore === null;
    const isNewRun = fresh.resumed === null && fresh.livingBefore.length === 0 && others.length === 0 && replacement?.status === "running" && old?.status === "interrupted";
    check(name, isNewRun && isWorkRight && reason.test(old?.failureReason ?? "") && spent.rounds === 1 && stage === "developing", `"${old?.failureReason}" · ${keepsWork ? "unfinished code kept" : "new worktree"}, rounds ${spent.rounds}`);
  };
  await checkRestarted("7 lost session: the step starts again and says why", "lost-session", /No conversation found/, { startCount: 3, keepsWork: true });
  await checkRestarted("8 lost worktree: the step starts again and says why", "lost-worktree", /its worktree is gone/, { startCount: 2, keepsWork: false });
  await checkRestarted("9 failing --resume: the step starts again and says why", "refused", /did not come back/, { startCount: 3, keepsWork: true });
  for (const title of ["lost-session", "lost-worktree", "refused"]) {
    fleet.setFlag(`finish-dev-${title}`);
    await fleet.stageOf(title, "done");
  }

  for (let start = 2; start <= 4; start++) {
    const resumed = await fleet.startOf("often", start);
    if (resumed.resumed !== firsts.often?.session) throw new Error(`Interruption ${start - 1} was not resumed`);
    await waitUntil("the run to be going", async () => (await fleet.runs("often"))[0]?.status === "running", STEP_TIMEOUT_MS);
    await fleet.shutDown();
    await fleet.start();
  }
  await checkRestarted("10 fourth interruption: no fourth resume, the step starts again and says why", "often", /already resumed 3 times/, { startCount: 5, keepsWork: true });
  const [often] = await fleet.runs("often");
  check("10 it was resumed three times before that", often?.resumedAt?.length === 3, `${often?.resumedAt?.length} resumes`);
}

async function checkStoppedByPerson(fleet: Fleet): Promise<void> {
  const titles = ["stopped", "stopped-then-killed"];
  for (const title of titles) await fleet.createTask(title);
  for (const title of titles) await fleet.sessionSaved((await fleet.startOf(title, 1)).session);
  const [stopped, stoppedThenKilled] = await Promise.all(titles.map((title) => fleet.task(title)));
  await fleet.request("stopTasks", { taskIds: [stopped?.id] });
  const isStopSaved = () => fleet.savedState().runs.some((run) => run.taskId === stoppedThenKilled?.id && run.stopRequestedAt);
  fleet.request("stopTasks", { taskIds: [stoppedThenKilled?.id] }).catch(() => undefined);
  while (!isStopSaved()) await sleep(1);
  await fleet.kill();
  const saved = fleet.savedState();
  const atKill = `run ${saved.runs.find((run) => run.taskId === stoppedThenKilled?.id && run.role === "dev")?.status}, task ${saved.tasks.find((task) => task.id === stoppedThenKilled?.id)?.stage}`;
  await fleet.start();
  await sleep(NOTHING_STARTS_MS);
  const agents = titles.flatMap((title) => fleet.starts(title));
  const stages = await Promise.all(titles.map(async (title) => (await fleet.task(title)).stage));
  const living = agents.filter((entry) => isAlive(entry.pid)).length;
  check("12 a task stopped by a person does not start again, also when the daemon is killed right after the stop", agents.length === 2 && living === 0 && stages.every((stage) => stage === "failed"), `saved when killed: ${atKill}; after the restart: stages ${stages.join(", ")}, agents started since ${agents.length - 2}, agents alive ${living}`);
}

function removeWordFrom(folder: string, word: string): number {
  let removed = 0;
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const path = join(folder, name);
    if (name.split(/[\\/]/).includes(".git") || !statSync(path).isFile()) continue;
    const content = readFileSync(path, "utf8");
    if (!content.includes(word)) continue;
    writeFileSync(path, content.replaceAll(word, "[removed]"));
    removed += 1;
  }
  return removed;
}

async function checkRealClaude(fleet: Fleet): Promise<void> {
  const word = `${REAL_WORDS[Math.floor(Math.random() * REAL_WORDS.length)]}-${Math.floor(1000 + Math.random() * 9000)}`;
  const waitCommand = `node -e "require('fs').writeFileSync('waiting.txt','x');setTimeout(()=>{},${REAL_COMMAND_SECONDS * 1000})"`;
  await fleet.createTask("remember", {
    goal: "answer.txt exists in the worktree and is not empty, shown by listing it",
    description: `The word to remember is ${word}. Do not write it anywhere yet.\n\n1. First run exactly this command in the foreground and wait for it: \`${waitCommand}\`\n2. After it, write the word to remember, and nothing else, to answer.txt.\n\nDone when:\n- answer.txt holds the word to remember`,
  });
  const runOf = async () => (await fleet.runs("remember"))[0];
  const worktree = await waitUntil("the real agent's worktree", async () => (await runOf())?.worktreePath, REAL_STEP_TIMEOUT_MS);
  await waitUntil("its slow command", () => existsSync(join(worktree, "waiting.txt")), REAL_STEP_TIMEOUT_MS);
  const before = await runOf();
  await fleet.shutDown();
  const cleaned = removeWordFrom(fleet.work, word);
  const isWordGone = removeWordFrom(fleet.work, word) === 0 && !existsSync(join(worktree, "answer.txt"));
  await fleet.start();
  const answerPath = join(worktree, "answer.txt");
  await waitUntil("the resumed agent to finish", async () => (await runOf())?.resumedAt?.length === 1 && !["queued", "running"].includes((await runOf())?.status ?? "queued"), REAL_STEP_TIMEOUT_MS);
  const after = await runOf();
  const answer = existsSync(answerPath) ? readFileSync(answerPath, "utf8").trim() : null;
  const isSameSession = Boolean(before?.sessionId) && before?.sessionId === after?.sessionId && after?.resumedAt?.length === 1;
  console.log(`   word removed from ${cleaned} file(s) while the daemon was off; model ${after?.modelUsed}; run ${after?.status}, resumed ${after?.resumedAt?.length ?? 0} time(s)`);
  const isCostKept = (before?.totalCostUsd ?? 0) > 0 && (after?.totalCostUsd ?? 0) > (before?.totalCostUsd ?? 0);
  check("real Claude: the cost before the restart stays counted", isCostKept, `${usd(before?.totalCostUsd)} before, ${usd(after?.totalCostUsd)} after the resumed run ended`);
  console.log(`   goal sent again: ${Boolean(after?.prompt.startsWith("/goal "))}, outcome ${after?.goalOutcome}`);
  check("real Claude: the same session goes on after the restart", isSameSession, `session id ${isSameSession ? "the same" : "different"}`);
  check("real Claude: the resumed session remembers the word it was told before", isWordGone && answer === word, `word ${answer === word ? "matches" : answer === null ? "was not written" : "does not match"}`);
}

const startedAt = Date.now();
if (process.argv.includes("--real")) {
  await withFleet("real", checkRealClaude, { environment: { AGENT_FLEET_CLAUDE: "claude", AGENT_FLEET_MODEL: process.env.AGENT_FLEET_MODEL ?? "haiku" }, roles: ["dev"] });
} else {
  await withFleet("code", checkCodeStep);
  await withFleet("steps", checkPlanAndReview);
  await withFleet("killed", checkKilledDaemon, { environment: { AGENT_FLEET_FAKE_OUTLIVES_DAEMON: "1" } });
  await withFleet("reused", checkReusedProcessNumber);
  await withFleet("lost", checkWhatCannotResume);
  await withFleet("person", checkStoppedByPerson);
}
const failures = results.filter((passed) => !passed).length;
console.log(`\n${results.length - failures}/${results.length} passed in ${secondsOf(Date.now() - startedAt)}`);
process.exit(failures === 0 ? 0 : 1);
