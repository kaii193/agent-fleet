import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import type { Task } from "@agent-fleet/shared";
import { systemGit } from "../../packages/daemon/src/git.ts";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import type { ClaudeRunExit } from "../../packages/daemon/src/run-executor.ts";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

type Fields = Record<string, unknown>;

const ROOT = resolve(import.meta.dirname, "..", "..");
const DAEMON_MAIN = join(ROOT, "packages", "daemon", "src", "main.ts");
const MCP_MAIN = join(ROOT, "packages", "mcp", "src", "main.ts");
const CREATED_AT = "2026-12-20T08:00:00.000Z";
const EARLIER = "2026-12-19T08:00:00.000Z";
const UPDATED_AT = "2026-12-21T08:00:00.000Z";
const HOUR_MS = 3_600_000;
const PROJECT_ID = "p1";
const PARENT_BRANCH = "feat/parent";
const FIX_BRANCH = "feat/fixed-pr";
const prUrl = (number: number) => `https://fake.invalid/pr/${number}`;
const MERGED = prUrl(1);
const CLOSED = prUrl(2);
const OPEN = prUrl(3);
const UNKNOWN_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const work = mkdtempSync(join(tmpdir(), "agent-fleet-not-needed-check-"));
const repoPath = join(work, "repo");
const children = new Set<ChildProcess>();
const results: boolean[] = [];

function check(part: string, name: string, passed: boolean, detail: unknown): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${part} ${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

const sleep = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

async function waitUntil(description: string, isReady: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isReady()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", ...args], { cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function commitFile(name: string): string {
  writeFileSync(join(repoPath, name), `${name}\n`);
  git("add", name);
  git("commit", "-q", "-m", `feat: ${name}`);
  return git("rev-parse", "HEAD");
}

function createRepository(): { onMain: string; onParent: string; onFix: string; unmerged: string } {
  const origin = join(work, "origin.git");
  mkdirSync(repoPath);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  commitFile("first");
  const branchWith = (branch: string, file: string) => {
    git("checkout", "-q", "-b", branch, "main");
    const commit = commitFile(file);
    git("push", "-q", "origin", branch);
    git("checkout", "-q", "main");
    return commit;
  };
  const onParent = branchWith(PARENT_BRANCH, "part");
  const onFix = branchWith(FIX_BRANCH, "fix");
  const unmerged = branchWith("feat/unmerged", "unmerged");
  const onMain = commitFile("second");
  git("push", "-q", "origin", "main");
  const states = ["MERGED", "CLOSED", "OPEN"];
  writeFileSync(join(work, "fake-prs.json"), JSON.stringify(states.map((state, index) => ({ number: index + 1, state, base: "main", head: FIX_BRANCH, title: state, body: "", autoMerge: false, createdAt: CREATED_AT, checks: [] }))));
  return { onMain, onParent, onFix, unmerged };
}

function savedTask(id: string, stage: Task["stage"], overrides: Fields = {}): Fields {
  return {
    id, homeProjectId: PROJECT_ID, title: `Task ${id}`, description: "Sample", stage, planRunIds: [], planPath: null, repoOrder: [], devRunIds: [], devStepIndex: 0,
    reviewRunId: null, reviewPath: null, revisionNote: null, failureReason: null, createdAt: CREATED_AT, updatedAt: UPDATED_AT, ...overrides,
  };
}

function savedRun(id: string, taskId: string, role: string, overrides: Fields = {}): Fields {
  return {
    id, projectId: PROJECT_ID, prompt: "Sample", worktreeName: id, status: "succeeded", createdAt: CREATED_AT, startedAt: null, finishedAt: null, sessionId: null,
    worktreePath: null, baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: null, taskId, role, ...overrides,
  };
}

function fixing(url: string): Fields {
  return { fixesPullRequest: { url, branch: FIX_BRANCH, mergeBase: null } };
}

function ownLanding(url: string): Fields {
  return { landings: [{ projectId: PROJECT_ID, branch: FIX_BRANCH, prUrl: url, autoMerge: false, state: "open", note: null }], ...fixing(url) };
}

function writeStateFile(directory: string, tasks: Fields[], runs: Fields[] = [], extra: Fields = {}): string {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "state.json");
  const repositorySettings = [{ projectId: PROJECT_ID, linkPaths: [], landing: "local", targetBranch: "main", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false } }];
  writeFileSync(path, JSON.stringify({ projects: [{ id: PROJECT_ID, name: "sample", repoPath }], runs, tasks, repositorySettings, ...extra }, null, 2));
  return path;
}

async function startOrchestrator(name: string, tasks: Fields[], runs: Fields[] = []) {
  const directory = join(work, name);
  const store = new StateStore(writeStateFile(directory, tasks, runs));
  for (const task of tasks) mkdirSync(join(directory, "tasks", String(task.id)), { recursive: true });
  const endings = new Map<string, (exit: ClaudeRunExit) => void>();
  const deletedWorktrees: string[] = [];
  let idCounter = 0;
  const orchestrator = await RunOrchestrator.create({
    store,
    runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
    git: systemGit,
    startRun: (input) => {
      const { promise: finished, resolve: finish } = Promise.withResolvers<ClaudeRunExit>();
      endings.set(input.cwd, finish);
      return { pid: 1000 + endings.size, finished, stop: async () => undefined };
    },
    computeWorktreeDiff: async () => "",
    deleteWorktree: async (location) => {
      deletedWorktrees.push(location.worktreeName);
      return { outcome: "deleted", branch: location.worktreeName };
    },
    gather: {
      mergeRun: async () => ({ outcome: "nothing-to-merge", integrationBranch: "fleet/x" }),
      prepareResolution: async () => ({ worktreePath: "", baseCommit: "", conflictedFiles: [] }),
      completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/x", commit: "" }),
    },
    autoGather: false,
    issueReader: { listLabeledIssues: async () => [] },
    issuePollMinutes: 0,
    prepareWorktree: async () => [],
    schedulerIntervalMs: 0,
    guardIntervalMs: 0,
    storage: {
      sizes: async () => ({ dataDir: directory, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
      removeRunFiles: async () => undefined,
      removeTaskFiles: async () => undefined,
      clearSweepReports: async () => 0,
      clearDaemonLog: async () => undefined,
    },
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(directory, "sweeps") },
    landingGit: systemLandingGit,
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async () => null,
    },
    skills: { listSkills: async () => [] },
    tasksRoot: join(directory, "tasks"),
    agent: { executable: "agent-fleet-no-such-claude", allowedTools: ["Read"], maxTurns: 5, maxBudgetUsd: 1, model: null },
    maxConcurrentRuns: 8,
    notify: () => undefined,
    reportError: (message, error) => console.log(`reported: ${message}: ${error instanceof Error ? error.message : String(error)}`),
    now: () => new Date(),
    createId: () => `run${String(++idCounter).padStart(5, "0")}`,
  });
  const taskOf = (id: string): Task => {
    const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
    if (!task) throw new Error(`No task ${id}`);
    return task;
  };
  const runsOf = (id: string) => orchestrator.listRuns().filter((run) => run.taskId === id);
  const endRunsOf = (id: string) => {
    for (const run of runsOf(id)) for (const [cwd, finish] of endings) if (cwd.includes(run.worktreeName)) finish({ outcome: "exited", exitCode: 1, stderrTail: "" });
  };
  return { orchestrator, taskOf, runsOf, endRunsOf, deletedWorktrees };
}

function describeClosed(task: Task): Fields {
  return { stage: task.stage, closure: task.closure ?? null };
}

function isClosedByFleet(task: Task, kind: string, url: string): boolean {
  return task.stage === "not-needed" && task.closure?.kind === kind && task.closure.closedBy === "agent-fleet" && isDeepStrictEqual(task.closure.reference, { kind: "pull-request", url });
}

async function refusalOf(call: () => Promise<unknown>): Promise<string | null> {
  return call().then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

async function checkSweepClosures(): Promise<void> {
  const { orchestrator, taskOf, runsOf, endRunsOf } = await startOrchestrator("sweep", [
    savedTask("fix-merged", "failed", { ...fixing(MERGED), failureReason: "The dev run was stopped", isStoppedByPerson: true }),
    savedTask("fix-closed", "on-hold", { ...fixing(CLOSED), isHeld: true, isChecked: true }),
    savedTask("fix-open", "on-hold", { ...fixing(OPEN), isHeld: true, isChecked: true }),
    savedTask("fix-replaced", "failed", { ...fixing(OPEN), stopKind: "stalled", needsPerson: "Không tiến thêm", createdAt: EARLIER }),
    savedTask("fix-stopped-by-person", "failed", { ...fixing(OPEN), isStoppedByPerson: true, createdAt: EARLIER }),
    savedTask("opened-it", "failed", { ...ownLanding(OPEN), stopKind: "stalled", createdAt: EARLIER }),
    savedTask("late-agent", "backlog", { ...fixing(MERGED), isChecked: true }),
    savedTask("own-closed", "on-hold", { ...ownLanding(CLOSED), isHeld: true, isChecked: true }),
    savedTask("own-merged", "on-hold", { ...ownLanding(MERGED), isHeld: true, isChecked: true }),
  ]);
  await waitUntil("the late agent to run", () => runsOf("late-agent").some((run) => run.status === "running"));
  const report = await orchestrator.runSweep();
  check("C1", "a task fixing a merged pull request is no longer needed", isClosedByFleet(taskOf("fix-merged"), "pull-request-merged", MERGED), describeClosed(taskOf("fix-merged")));
  check("C1", "a task fixing a closed pull request is no longer needed", isClosedByFleet(taskOf("fix-closed"), "pull-request-closed", CLOSED), describeClosed(taskOf("fix-closed")));
  check("C1", "the sweep had no error", report.errors.length === 0, report.errors);
  check("C9", "a stopped fix task is closed once a newer task fixes the same open pull request", isClosedByFleet(taskOf("fix-replaced"), "replaced", OPEN) && taskOf("fix-replaced").needsPerson === null, describeClosed(taskOf("fix-replaced")));
  check("C9", "one a person stopped, and the task that opened the pull request, stay", taskOf("fix-stopped-by-person").stage === "failed" && taskOf("opened-it").stage === "failed", [describeClosed(taskOf("fix-stopped-by-person")), describeClosed(taskOf("opened-it"))]);
  const stageBeforeEnd = taskOf("late-agent").stage;
  endRunsOf("late-agent");
  await waitUntil("the late agent to end", () => runsOf("late-agent").every((run) => run.status !== "running"));
  await sleep(100);
  check("C1", "an agent that ends after the task was closed does not change it", stageBeforeEnd === "not-needed" && isClosedByFleet(taskOf("late-agent"), "pull-request-merged", MERGED), { stageBeforeEnd, runs: runsOf("late-agent").map((run) => run.status), ...describeClosed(taskOf("late-agent")) });
  check("C8", "a task whose pull request is open is left alone", taskOf("fix-open").stage === "on-hold" && taskOf("fix-open").updatedAt === UPDATED_AT, describeClosed(taskOf("fix-open")));
  check("C8", "a reopened task whose own pull request was closed without a merge is failed", taskOf("own-closed").stage === "failed" && !taskOf("own-closed").closure, { ...describeClosed(taskOf("own-closed")), reason: taskOf("own-closed").failureReason });
  check("C8", "a reopened task whose own pull request was merged is no longer needed", isClosedByFleet(taskOf("own-merged"), "pull-request-merged", MERGED), describeClosed(taskOf("own-merged")));
  const failedBefore = taskOf("own-closed");
  await orchestrator.runSweep();
  check("C8", "the next sweep leaves that failed task as it is", isDeepStrictEqual(taskOf("own-closed"), failedBefore), { stage: taskOf("own-closed").stage, updatedAt: [failedBefore.updatedAt, taskOf("own-closed").updatedAt] });
}

async function checkDependents(commits: ReturnType<typeof createRepository>): Promise<void> {
  const dependsOn = (id: string) => ({ dependsOn: [id], isChecked: true });
  const { orchestrator, taskOf, runsOf, deletedWorktrees } = await startOrchestrator(
    "dependents",
    [
      savedTask("elsewhere", "rejected", { planRunIds: ["plan-run"], devRunIds: ["dev-run"] }),
      savedTask("after-elsewhere", "backlog", dependsOn("elsewhere")),
      savedTask("obsolete", "failed", { ...fixing(MERGED), failureReason: "Stopped" }),
      savedTask("after-obsolete", "backlog", dependsOn("obsolete")),
      savedTask("parent", "backlog", { integrationBranch: PARENT_BRANCH, criteria: ["The whole branch works"], ...dependsOn("part") }),
      savedTask("part", "rejected", { parentId: "parent" }),
      savedTask("fix-task", "rejected", fixing(OPEN)),
      savedTask("busy", "backlog", { isChecked: true }),
    ],
    [savedRun("plan-run", "elsewhere", "plan", { worktreePath: join(work, "plan-run") }), savedRun("dev-run", "elsewhere", "dev", { worktreePath: join(work, "dev-run") })],
  );
  const mark = (taskId: string, commit: string) => orchestrator.closeTaskDoneElsewhere({ taskId, commit, closedBy: "app-user" });
  const started = (id: string) => runsOf(id).length > 0;

  await waitUntil("the busy task to run", () => runsOf("busy").some((run) => run.status === "running"));
  const busyBefore = taskOf("busy");
  const busyRefusal = await refusalOf(() => mark("busy", commits.onMain));
  check("C5", "a task whose agent is running is refused and unchanged", busyRefusal?.includes("stop the task first") === true && isDeepStrictEqual(taskOf("busy"), busyBefore), busyRefusal);

  const parentBefore = taskOf("parent");
  const parentRefusal = await refusalOf(() => mark("parent", commits.onMain));
  check("C5", "a parent with an unfinished sub-task is refused and unchanged", parentRefusal?.includes("unfinished sub-tasks: ") === true && isDeepStrictEqual(taskOf("parent"), parentBefore), parentRefusal);

  const report = await orchestrator.runSweep();
  await sleep(300);
  const blocked = report.blockedTasks.find((note) => note.taskId === "after-obsolete");
  check("C6", "before anything is marked, no dependent task ran", !started("after-elsewhere") && !started("after-obsolete") && !started("parent"), orchestrator.listRuns().map((run) => run.taskId).join());
  check("C6", "a task does not run after Agent Fleet closed the one before it, and the sweep reports it as blocked", taskOf("obsolete").stage === "not-needed" && !started("after-obsolete") && blocked !== undefined, { dependencyClosedAs: taskOf("obsolete").closure?.kind, dependentStage: taskOf("after-obsolete").stage, dependentStarted: started("after-obsolete"), blocked });

  await mark("elsewhere", commits.onMain);
  await waitUntil("the dependent task to start", () => started("after-elsewhere"), 10_000).catch(() => undefined);
  check("C6", "a task runs after the one before it was marked done elsewhere", started("after-elsewhere"), { dependencyClosedAs: taskOf("elsewhere").closure?.kind, dependentStage: taskOf("after-elsewhere").stage, dependentStarted: started("after-elsewhere") });
  const developerWorktree = orchestrator.listRuns().find((run) => run.id === "dev-run")?.worktreePath;
  check("C4", "marking removes the planner's worktree and keeps the developer's", deletedWorktrees.join() === "plan-run" && developerWorktree === join(work, "dev-run"), { deletedWorktrees, developerWorktree });

  const partRefusal = await refusalOf(() => mark("part", commits.onMain));
  await mark("part", commits.onParent);
  await waitUntil("the parent task to start", () => started("parent"), 10_000).catch(() => undefined);
  check("C6", "a sub-task's commit is checked on the parent's branch, and the parent then runs", partRefusal?.includes(PARENT_BRANCH) === true && taskOf("part").stage === "not-needed" && started("parent"), { refusalForMain: partRefusal, partStage: taskOf("part").stage, parentStage: taskOf("parent").stage, parentStarted: started("parent"), parentStop: taskOf("parent").failureReason });

  const fixRefusal = await refusalOf(() => mark("fix-task", commits.onMain));
  await mark("fix-task", commits.onFix);
  check("C4", "the commit of a task fixing a pull request is checked on that pull request's branch", fixRefusal?.includes(FIX_BRANCH) === true && taskOf("fix-task").stage === "not-needed", { refusalForMain: fixRefusal, ...describeClosed(taskOf("fix-task")) });
}

function isolatedEnvironment(dataDir: string, pipe: string): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_"));
  return {
    ...Object.fromEntries(inherited),
    AGENT_FLEET_DATA_DIR: dataDir,
    AGENT_FLEET_PIPE: pipe,
    AGENT_FLEET_SKILLS_DIR: join(dataDir, "skills"),
    AGENT_FLEET_CLAUDE: "agent-fleet-no-such-claude",
    AGENT_FLEET_GH: join(import.meta.dirname, "fake-gh.mjs"),
    AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
    AGENT_FLEET_SWEEP_MINUTES: "0",
    AGENT_FLEET_PR_REVIEW_MINUTES: "0",
  };
}

function track(child: ChildProcess): ChildProcess {
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

async function withDaemon<T>(name: string, dataDir: string, use: (pipe: string) => Promise<T>): Promise<T> {
  const pipe = `\\\\.\\pipe\\agent-fleet-not-needed-${name}-${process.pid}`;
  const daemon = track(spawn(process.execPath, [DAEMON_MAIN], { env: isolatedEnvironment(dataDir, pipe), stdio: "ignore" }));
  await waitUntil(`the ${name} daemon`, () => isDaemonListening(pipe));
  try {
    return await use(pipe);
  } finally {
    await requestDaemon(pipe, "shutdown").catch(() => undefined);
    await waitUntil(`the ${name} daemon to end`, () => !children.has(daemon), 10_000).catch(() => daemon.kill());
  }
}

async function startMcp(pipe: string) {
  const server = track(spawn(process.execPath, [MCP_MAIN], { env: { ...isolatedEnvironment(work, pipe) }, stdio: ["pipe", "pipe", "ignore"] }));
  if (!server.stdin || !server.stdout) throw new Error("The MCP server has no stdio");
  const { stdin, stdout } = server;
  const pending = new Map<number, (message: { result: { isError?: boolean; content: { text: string }[] } }) => void>();
  createInterface({ input: stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let nextId = 1;
  const request = (method: string, params: Fields) =>
    new Promise<{ result: { isError?: boolean; content: { text: string }[] } }>((done) => {
      const id = nextId++;
      pending.set(id, done);
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
  const callTool = async (name: string, args: Fields) => {
    const { result } = await request("tools/call", { name, arguments: args });
    const text = result.content[0]?.text ?? "";
    return { isRefused: Boolean(result.isError), text, value: result.isError ? null : JSON.parse(text) };
  };
  return { callTool, stop: () => stdin.end() };
}

async function checkMcp(commits: ReturnType<typeof createRepository>): Promise<void> {
  const dataDir = join(work, "mcp-data");
  writeStateFile(
    dataDir,
    [
      savedTask("rejected-task", "rejected"),
      savedTask("held-task", "on-hold", { isHeld: true, isChecked: true }),
      savedTask("target-task", "on-hold", { isHeld: true, isChecked: true }),
      savedTask("working-task", "developing", { isChecked: true, steps: [{ role: "dev", agentId: "a", waitForApproval: false }], devRunIds: ["working-run"] }),
      savedTask("parent-task", "on-hold", { isHeld: true, isChecked: true, integrationBranch: PARENT_BRANCH, dependsOn: ["child-task"] }),
      savedTask("child-task", "on-hold", { isHeld: true, isChecked: true, parentId: "parent-task" }),
      savedTask("finished-task", "done"),
    ],
    [savedRun("working-run", "working-task", "dev", { status: "queued" })],
    { pausedUntil: new Date(Date.now() + HOUR_MS).toISOString() },
  );
  await withDaemon("mcp", dataDir, async (pipe) => {
    const { callTool, stop } = await startMcp(pipe);
    const listTasks = (): Promise<Task[]> => requestDaemon(pipe, "listTasks") as Promise<Task[]>;
    const shortCommit = commits.onMain.slice(0, 7);

    const refusals: [string, Fields, string][] = [
      ["no reference", { task_id: "target-task" }, "give exactly one"],
      ["both references", { task_id: "target-task", commit: shortCommit, pull_request: MERGED }, "not both"],
      ["a pull request that is still open", { task_id: "target-task", pull_request: OPEN }, "is open, not merged"],
      ["a pull request closed without a merge", { task_id: "target-task", pull_request: CLOSED }, "is closed, not merged"],
      ["a commit that is not on the target branch", { task_id: "target-task", commit: commits.unmerged }, "is not on the branch main"],
      ["a commit that does not exist", { task_id: "target-task", commit: UNKNOWN_COMMIT }, "is not in this repository"],
      ["a task with an agent", { task_id: "working-task", commit: shortCommit }, "stop the task first"],
      ["a parent whose sub-task is not finished", { task_id: "parent-task", commit: shortCommit }, "unfinished sub-tasks: \"Task child-task\""],
      ["a task that is already done", { task_id: "finished-task", commit: shortCommit }, "is done; only a task"],
    ];
    for (const [name, args, reason] of refusals) {
      const before = await listTasks();
      const answer = await callTool("mark_done_elsewhere", args);
      const isUnchanged = isDeepStrictEqual(await listTasks(), before);
      check("C5", `${name} is refused and every task is unchanged`, answer.isRefused && answer.text.includes(reason) && isUnchanged, `sent ${JSON.stringify(args)}; unchanged ${isUnchanged}; reason: ${answer.text}`);
    }

    const markThenRead = async (name: string, args: Fields, reference: Fields) => {
      const marked = await callTool("mark_done_elsewhere", args);
      const { value } = await callTool("get_task", { task_id: args.task_id });
      const isRight = !marked.isRefused && value.stage === "not-needed" && value.closure?.kind === "done-elsewhere" && value.closure.closedBy === "mcp-user" && isDeepStrictEqual(value.closure.reference, reference);
      check("C4", name, isRight, marked.isRefused ? marked.text : { stage: value.stage, closure: value.closure, next: value.next });
    };
    await markThenRead("a rejected task is marked with a short commit, kept as the full hash", { task_id: "rejected-task", commit: shortCommit }, { kind: "commit", commit: commits.onMain });
    await markThenRead("an On hold task is marked with a merged pull request", { task_id: "held-task", pull_request: MERGED }, { kind: "pull-request", url: MERGED });
    const listed = (await callTool("list_tasks", { stage: "not-needed" })).value.map((task: { taskId: string }) => task.taskId).sort();
    check("C4", "list_tasks finds both by the new stage", listed.join() === "held-task,rejected-task", listed);
    const again = await callTool("mark_done_elsewhere", { task_id: "held-task", pull_request: MERGED });
    check("C5", "a task that is no longer needed cannot be marked again", again.isRefused && again.text.includes("is not-needed; only a task"), again.text);
    stop();
  });
}

async function checkOldState(): Promise<void> {
  const dataDir = join(work, "old-data");
  const reason = (url: string, ending: string) => `Không cần làm nữa: pull request ${url} đã ${ending}, nên không còn gì để sửa trên nó.`;
  const statePath = writeStateFile(dataDir, [
    savedTask("old-merged", "rejected", { ...fixing(MERGED), failureReason: reason(MERGED, "merge"), failureSummary: reason(MERGED, "merge") }),
    savedTask("old-closed", "rejected", { ...fixing(CLOSED), failureReason: reason(CLOSED, "đóng"), failureSummary: reason(CLOSED, "đóng") }),
    savedTask("by-person", "rejected"),
    savedTask("fix-by-person", "rejected", fixing(OPEN)),
    savedTask("old-done", "done"),
  ]);
  const original = readFileSync(statePath);
  const hashOf = (content: Buffer) => createHash("sha256").update(content).digest("hex");
  const backups = () => readdirSync(dataDir).filter((name) => name.endsWith(".bak"));
  const startOnce = (name: string) => withDaemon(name, dataDir, async (pipe) => (await requestDaemon(pipe, "listTasks")) as Task[]);

  const tasks = new Map((await startOnce("old-first")).map((task) => [task.id, task]));
  const afterFirst = readFileSync(statePath);
  const backupAfterFirst = backups();
  const converted = [tasks.get("old-merged"), tasks.get("old-closed")].map((task) => ({ id: task?.id, stage: task?.stage, closure: task?.closure, updatedAt: task?.updatedAt }));
  const isConverted = isDeepStrictEqual(converted, [
    { id: "old-merged", stage: "not-needed", closure: { kind: "pull-request-merged", closedBy: "agent-fleet", reference: { kind: "pull-request", url: MERGED }, at: UPDATED_AT }, updatedAt: UPDATED_AT },
    { id: "old-closed", stage: "not-needed", closure: { kind: "pull-request-closed", closedBy: "agent-fleet", reference: { kind: "pull-request", url: CLOSED }, at: UPDATED_AT }, updatedAt: UPDATED_AT },
  ]);
  check("C7", "the tasks Agent Fleet closed get the new stage", isConverted, converted);
  const kept = ["by-person", "fix-by-person", "old-done"].map((id) => ({ id, stage: tasks.get(id)?.stage, closure: tasks.get(id)?.closure, updatedAt: tasks.get(id)?.updatedAt }));
  check("C7", "the tasks a person rejected, and a done task, stay as they were", kept.map((task) => task.stage).join() === "rejected,rejected,done" && kept.every((task) => task.closure === null && task.updatedAt === UPDATED_AT), kept);
  const backup = readFileSync(join(dataDir, backupAfterFirst[0] ?? ""));
  check("C7", "one backup holds the same bytes as the original file", backupAfterFirst.length === 1 && backup.equals(original), { original: hashOf(original), backup: hashOf(backup), files: backupAfterFirst });
  await startOnce("old-second");
  const afterSecond = readFileSync(statePath);
  check("C7", "the second start changes nothing", afterSecond.equals(afterFirst) && isDeepStrictEqual(backups(), backupAfterFirst), { stateAfterFirst: hashOf(afterFirst), stateAfterSecond: hashOf(afterSecond), files: backups() });
}

async function runAll(): Promise<void> {
  process.env.AGENT_FLEET_GH = join(import.meta.dirname, "fake-gh.mjs");
  const commits = createRepository();
  for (const part of [checkSweepClosures, () => checkMcp(commits), () => checkDependents(commits), checkOldState]) {
    await part().catch((error: unknown) => check("--", "the part runs to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error)));
  }
}

try {
  await runAll();
} finally {
  for (const child of children) child.kill();
  await sleep(300);
  await deleteTemporaryFolder(work);
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
