import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Task } from "@agent-fleet/shared";
import { startIpcServer } from "../../packages/daemon/src/ipc-server.ts";
import { RunOrchestrator, type OrchestratorDependencies } from "../../packages/daemon/src/orchestrator.ts";
import { createRequestHandlers } from "../../packages/daemon/src/request-handlers.ts";
import type { ClaudeRunExit } from "../../packages/daemon/src/run-executor.ts";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import type { RescueContext, RescueDecision } from "../../packages/daemon/src/task-rescuer.ts";
import { standingOf } from "../../packages/shared/src/pull-request-standing.ts";
import { requestDaemon } from "../lib/daemon-client.mjs";

type Fields = Record<string, unknown>;
type Writer = (context: RescueContext) => Promise<RescueDecision>;
type SavedRescues = Record<string, Fields>;

const ROOT = resolve(import.meta.dirname, "..", "..");
const MCP_MAIN = join(ROOT, "packages", "mcp", "src", "main.ts");
const REPO_PATH = "C:/repos/demo";
const PROJECT_ID = "p1";
const START = Date.parse("2026-12-20T08:00:00.000Z");
const AFTER_SETTLING_MS = 61_000;
const RUN_LENGTH_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
const RESCUER_ID = "task-rescuer";
const work = mkdtempSync(join(tmpdir(), "agent-fleet-rescue-gave-up-"));
const pipe = `\\\\.\\pipe\\agent-fleet-rescue-gave-up-${process.pid}`;
const shotsIndex = process.argv.indexOf("--shots");
const shotsDir = shotsIndex < 0 ? null : resolve(process.argv[shotsIndex + 1] ?? join(work, "shots"));
const results: boolean[] = [];
let clock = START;

function check(part: string, name: string, passed: boolean, detail: unknown): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${part} ${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

async function waitUntil(description: string, isReady: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isReady()) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const devOnly = [{ role: "dev", agentId: "a", waitForApproval: false }];
const planThenDev = [{ role: "plan", agentId: "p", waitForApproval: false }, ...devOnly];

function stoppedTask(id: string, title: string, overrides: Fields = {}): Fields {
  const at = new Date(clock).toISOString();
  return {
    id, homeProjectId: PROJECT_ID, title, description: `${title}. Done when: the sample test passes.`, stage: "failed", workflowName: "Quick", steps: devOnly, goal: { condition: "Unit tests you write pass", rounds: 4 },
    planRunIds: [], planPath: null, repoOrder: [[PROJECT_ID]], devRunIds: [], devStepIndex: 0, reviewRunId: null, reviewPath: null, revisionNote: null, failureReason: "code: Two checks still fail", retryCount: 3, isChecked: true,
    createdAt: at, updatedAt: at, ...overrides,
  };
}

const answer = (verdict: RescueDecision["verdict"], reason: string, decision: string | null = null): RescueDecision => ({ verdict, reason, goal: null, decision });
const leaves = (decision: string | null = null): Writer => async () => answer("leave", "Không cách nào của worker giúp được task này.", decision);
const timesOut: Writer = async () => {
  throw new Error("The rescue writer timed out after 300 s");
};

interface FleetInput {
  name: string;
  tasks?: Fields[];
  rescues?: SavedRescues;
  mode?: "merge" | "shadow";
  writers?: Record<string, Writer>;
  runs?: Fields[];
}

async function startFleet({ name, tasks, rescues, mode = "merge", writers = {}, runs = [] }: FleetInput) {
  const directory = join(work, name);
  const statePath = join(directory, "state.json");
  mkdirSync(directory, { recursive: true });
  if (tasks) {
    const agents = [["a", "dev"], ["p", "plan"]].map(([id, role]) => ({ id, name: id, role, model: null, skills: [], instructions: "", projectIds: [PROJECT_ID], commandAllowlist: ["*"] }));
    const workerSettings = [{ id: RESCUER_ID, isEnabled: true, mode, projectIds: [], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }];
    writeFileSync(statePath, JSON.stringify({ projects: [{ id: PROJECT_ID, name: "demo", repoPath: REPO_PATH }], runs, tasks, agents, workerSettings }));
    for (const task of tasks) mkdirSync(join(directory, "tasks", String(task.id)), { recursive: true });
  }
  if (rescues) writeFileSync(join(directory, "task-rescues.json"), JSON.stringify({ version: 4, rescues, activity: [] }));
  const asked: { title: string; attempt: number }[] = [];
  const endings = new Map<string, (exit: ClaudeRunExit) => void>();
  let idCounter = 0;
  const deps: OrchestratorDependencies = {
    store: new StateStore(statePath),
    runLog: { append: () => undefined, close: async () => undefined, read: async () => [] },
    git: { resolveRepoRoot: async () => REPO_PATH, readHeadCommit: async () => "abc123" },
    startRun: ({ cwd }) => {
      const { promise: finished, resolve: finish } = Promise.withResolvers<ClaudeRunExit>();
      endings.set(cwd, finish);
      return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "" }) };
    },
    computeWorktreeDiff: async () => "",
    deleteWorktree: async (location) => ({ outcome: "deleted", branch: `worktree-${location.worktreeName}` }),
    gather: {
      mergeRun: async () => ({ outcome: "nothing-to-merge", integrationBranch: "fleet/x" }),
      prepareResolution: async () => ({ worktreePath: "C:/wt/resolve", baseCommit: "abc", conflictedFiles: [] }),
      completeResolution: async () => ({ outcome: "resolved", gatherBranch: "fleet/x", commit: "def" }),
    },
    autoGather: false,
    issueReader: { listLabeledIssues: async () => [] },
    issuePollMinutes: 0,
    prepareWorktree: async () => [],
    schedulerIntervalMs: 0,
    storage: {
      sizes: async () => ({ dataDir: work, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
      removeRunFiles: async () => undefined,
      removeTaskFiles: async () => undefined,
      clearSweepReports: async () => 0,
      clearDaemonLog: async () => undefined,
    },
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(directory, "sweeps") },
    landingGit: {
      fetchTarget: async () => "origin/main",
      commitAll: async () => false,
      pushBranch: async () => undefined,
      createPullRequest: async () => "https://fake.invalid/pr/1",
      createIssue: async () => 101,
      enableAutoMerge: async () => undefined,
      pullRequestState: async () => "OPEN",
      ensureRemoteBranch: async () => undefined,
      mergeIntoBranch: async () => undefined,
      pullRequestDetails: async () => ({ createdAt: new Date(clock).toISOString(), checks: "passing" }),
    } as unknown as OrchestratorDependencies["landingGit"],
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async () => null,
    },
    skills: { listSkills: async () => [] },
    tasksRoot: join(directory, "tasks"),
    agent: { executable: "claude", allowedTools: ["Read"], maxTurns: 5, maxBudgetUsd: 1, model: "sonnet" },
    maxConcurrentRuns: 20,
    notify: () => undefined,
    reportError: (message, error) => process.env.SHOW_ERRORS && console.error(message, error),
    now: () => new Date(clock),
    createId: () => `${name}-run-${++idCounter}`,
    rescueTask: async (context) => {
      asked.push({ title: context.title, attempt: context.attempt });
      return (writers[context.title] ?? (async () => answer("retry", "Lỗi có vẻ tạm thời.")))(context);
    },
  };
  const orchestrator = await RunOrchestrator.create(deps);
  await orchestrator.runWorkerNow(RESCUER_ID);
  const task = (id: string): Task => {
    const found = orchestrator.listTasks().find((candidate) => candidate.id === id);
    if (!found) throw new Error(`No task ${id}`);
    return found;
  };
  const poll = async () => {
    clock += AFTER_SETTLING_MS;
    await orchestrator.runWorkerNow(RESCUER_ID);
  };
  const failRunOf = async (id: string) => {
    const endingOfRun = () => {
      const run = orchestrator.listRuns().find((candidate) => candidate.taskId === id && candidate.status === "running");
      return run && [...endings].find(([cwd]) => cwd.includes(run.worktreeName))?.[1];
    };
    await waitUntil(`a run of ${id}`, () => endingOfRun() !== undefined);
    clock += RUN_LENGTH_MS;
    endingOfRun()?.({ outcome: "exited", exitCode: 1, stderrTail: "The planner lost its connection" });
    await waitUntil(`${id} to stop`, () => task(id).stage === "failed");
  };
  const timesAsked = (title: string) => asked.filter((entry) => entry.title === title).length;
  return { orchestrator, task, poll, failRunOf, asked, timesAsked, directory, statePath };
}

type Fleet = Awaited<ReturnType<typeof startFleet>>;

function snapshotOf(task: Task): Fields {
  return { stage: task.stage, rescueGaveUp: task.rescueGaveUp ?? null, rescueFailures: task.rescueFailures, attempts: task.rescueAttempts?.length };
}

const DIAGNOSIS_NOTE = "The import rule and the export rule disagree.";
const DIAGNOSIS = `# Root cause\n${DIAGNOSIS_NOTE}\nSummary: Quy tắc nhập và quy tắc xuất trái nhau nên không bản nào đạt đủ tiêu chí.\nNeeded: Chọn giữ quy tắc nhập hay quy tắc xuất.\nDiagnosis: spec\n`;
const ROOT_CAUSE = "Quy tắc nhập và quy tắc xuất trái nhau nên không bản nào đạt đủ tiêu chí.";
const diagnosed = { diagnosisNote: DIAGNOSIS_NOTE, failureKind: "spec", failureReason: `spec: ${DIAGNOSIS_NOTE}` };

function saveDiagnosis(fleet: string, taskId: string): void {
  mkdirSync(join(work, fleet, "tasks", taskId), { recursive: true });
  writeFileSync(join(work, fleet, "tasks", taskId, "diagnosis.md"), DIAGNOSIS);
}

async function checkUsedUp(): Promise<Fleet> {
  saveDiagnosis("used-up", "three-rescues");
  const fleet = await startFleet({
    name: "used-up",
    tasks: [stoppedTask("three-rescues", "Import the price list", { steps: planThenDev, ...diagnosed }), stoppedTask("with-work", "Export the price list", { devRunIds: ["with-work-run"] }), stoppedTask("other-task", "Sort the price list", { stage: "on-hold", isHeld: true, failureReason: null })],
    rescues: { "with-work": { count: 3, handledStopAt: null } },
    runs: [{ id: "with-work-run", projectId: PROJECT_ID, prompt: "x", worktreeName: "with-work-run", status: "succeeded", createdAt: new Date(clock).toISOString(), startedAt: null, finishedAt: null, sessionId: null, worktreePath: null, baseCommit: null, totalCostUsd: null, permissionDenialCount: 0, failureReason: null, taskId: "with-work", role: "dev" }],
  });
  for (let rescue = 1; rescue <= 3; rescue++) {
    await fleet.poll();
    await fleet.failRunOf("three-rescues");
    check("C1", `after rescue ${rescue} the task stopped again and is not marked`, !fleet.task("three-rescues").rescueGaveUp && fleet.task("three-rescues").rescueAttempts?.length === rescue, snapshotOf(fleet.task("three-rescues")));
  }
  await fleet.poll();
  const { rescueGaveUp: mark, rescueAttempts = [], stage } = fleet.task("three-rescues");
  check("C1", "rescued 3 times with no developer run: marked with the first cause, the count and the time", stage === "failed" && mark?.code === "out-of-rescues" && mark.rootCause === ROOT_CAUSE && mark.needed === "Chọn giữ quy tắc nhập hay quy tắc xuất." && mark.rescues === 3 && mark.at === new Date(clock).toISOString(), mark);
  check("C1", "the latest stop has another cause, and the mark says so", Boolean(mark?.why.includes("Lần dừng gần nhất: ")) && fleet.timesAsked("Import the price list") === 3, `asked ${fleet.timesAsked("Import the price list")} time(s); why: ${mark?.why}`);
  check("C6", "each rescue is kept with its time, the stop it answered and what the worker did", rescueAttempts.length === 3 && rescueAttempts[0]?.stoppedBecause === ROOT_CAUSE && rescueAttempts.every((attempt) => attempt.verdict === "retry" && attempt.reason !== "" && attempt.at !== ""), rescueAttempts);
  const withWork = fleet.task("with-work");
  check("C1", "one with work still goes out as a pull request and is not marked", withWork.stage !== "failed" && !withWork.rescueGaveUp && withWork.passedSteps.some((line) => line.startsWith("Task Rescue Worker opened it unfinished")), snapshotOf(withWork));
  const saved = JSON.parse(readFileSync(fleet.statePath, "utf8")).tasks.find((task: Task) => task.id === "three-rescues");
  check("C1", "the mark is written in the state file", saved.rescueGaveUp?.rootCause === ROOT_CAUSE, saved.rescueGaveUp);
  return fleet;
}

async function checkLeft(): Promise<void> {
  const titles = { diagnosed: "Merge duplicate customers", reason: "Round the tax", summary: "Print the invoice" };
  saveDiagnosis("left", "left-diagnosed");
  const fleet = await startFleet({
    name: "left",
    tasks: [stoppedTask("left-diagnosed", titles.diagnosed, diagnosed), stoppedTask("left-reason", titles.reason), stoppedTask("left-summary", titles.summary, { failureSummary: "Máy in mẫu không trả lời." })],
    writers: { [titles.diagnosed]: leaves(), [titles.reason]: leaves("Chọn làm tròn lên hay làm tròn xuống."), [titles.summary]: leaves() },
  });
  await fleet.poll();
  const [withDiagnosis, withReason, withSummary] = ["left-diagnosed", "left-reason", "left-summary"].map((id) => fleet.task(id));
  check("C2", "left as it is: marked with the diagnosis's cause and what it needs", withDiagnosis?.rescueGaveUp?.code === "left" && withDiagnosis.rescueGaveUp.rootCause === ROOT_CAUSE && withDiagnosis.rescueGaveUp.needed === "Chọn giữ quy tắc nhập hay quy tắc xuất.", withDiagnosis?.rescueGaveUp);
  check("C2", "without a diagnosis the cause is the saved stop reason", withReason?.rescueGaveUp?.rootCause === 'Task dừng với lý do đã lưu: "Two checks still fail"' && withReason.rescueGaveUp.needed === "Chọn làm tròn lên hay làm tròn xuống.", `saved reason: ${withReason?.failureReason}; mark: ${JSON.stringify(withReason?.rescueGaveUp)}`);
  check("C2", "a saved plain summary of the reason is used first", withSummary?.rescueGaveUp?.rootCause === "Máy in mẫu không trả lời.", `saved summary: ${withSummary?.failureSummary}; mark: ${JSON.stringify(withSummary?.rescueGaveUp)}`);
  await fleet.poll();
  check("C2", "the worker does not ask about a marked task again", fleet.asked.length === 3, `asked ${fleet.asked.length} time(s) in all`);
}

async function checkErrors(): Promise<void> {
  const titles = { once: "Send the receipt", always: "Show the stock", blocked: "Ship the parcel" };
  let calls = 0;
  const fleet = await startFleet({
    name: "errors",
    tasks: [stoppedTask("fails-once", titles.once), stoppedTask("fails-always", titles.always), stoppedTask("held", "Pack the parcel", { stage: "on-hold", isHeld: true, failureReason: null }), stoppedTask("cannot-resume", titles.blocked, { dependsOn: ["held"] })],
    writers: { [titles.once]: async (context) => (++calls === 1 ? timesOut(context) : answer("retry", "Lỗi tạm thời.")), [titles.always]: timesOut, [titles.blocked]: async () => answer("decide", "Chọn cách đơn giản.", "Use the simple way.") },
  });
  await fleet.poll();
  check("C3", "after the first timeout neither task is marked", ["fails-once", "fails-always"].every((id) => !fleet.task(id).rescueGaveUp && fleet.task(id).stage === "failed" && fleet.task(id).rescueFailures === 1), `asked ${fleet.timesAsked(titles.once)} and ${fleet.timesAsked(titles.always)} time(s); ${JSON.stringify(snapshotOf(fleet.task("fails-always")))}`);
  await fleet.poll();
  check("C3", "the next check asks again and rescues the one that answers", fleet.timesAsked(titles.once) === 2 && fleet.task("fails-once").stage !== "failed" && !fleet.task("fails-once").rescueGaveUp, `asked ${fleet.timesAsked(titles.once)} time(s); ${JSON.stringify(snapshotOf(fleet.task("fails-once")))}`);
  check("C3", "two timeouts do not mark a task", !fleet.task("fails-always").rescueGaveUp && fleet.task("fails-always").rescueFailures === 2, `asked ${fleet.timesAsked(titles.always)} time(s); ${JSON.stringify(snapshotOf(fleet.task("fails-always")))}`);
  await fleet.poll();
  const always = fleet.task("fails-always");
  check("C3", "the third timeout marks it", fleet.timesAsked(titles.always) === 3 && always.rescueGaveUp?.code === "worker-error" && always.rescueGaveUp.rescues === 0, `asked ${fleet.timesAsked(titles.always)} time(s); ${JSON.stringify(always.rescueGaveUp)}`);
  check("C3", "an answer that cannot be carried out counts as an error too, so it is not tried forever", fleet.task("cannot-resume").rescueGaveUp?.code === "worker-error" && fleet.timesAsked(titles.blocked) === 3, `asked ${fleet.timesAsked(titles.blocked)} time(s); ${JSON.stringify(snapshotOf(fleet.task("cannot-resume")))}`);
  await fleet.poll();
  check("C3", "it is not asked about again", fleet.timesAsked(titles.always) === 3, `asked ${fleet.timesAsked(titles.always)} time(s)`);
}

async function checkNotMarked(): Promise<void> {
  const titles = { retry: "Read the mailbox", person: "Rename the button", late: "Draw the map", edited: "Colour the map" };
  const gates = { late: Promise.withResolvers<void>(), edited: Promise.withResolvers<void>() };
  const slowLeave = (gate: Promise<void>): Writer => async (context) => {
    await gate;
    return leaves()(context);
  };
  const fleet = await startFleet({
    name: "not-marked",
    tasks: [stoppedTask("retrying", titles.retry, { isRetryable: true, nextAttemptAt: new Date(clock + HOUR_MS).toISOString(), retryCount: 1 }), stoppedTask("by-person", titles.person, { isStoppedByPerson: true }), stoppedTask("late", titles.late), stoppedTask("edited", titles.edited)],
    writers: { [titles.retry]: leaves(), [titles.person]: leaves(), [titles.late]: slowLeave(gates.late.promise), [titles.edited]: slowLeave(gates.edited.promise) },
  });
  const isJustStopped = !fleet.task("late").rescueGaveUp && fleet.asked.length === 0;
  check("C4", "a task that just stopped and waits for rescue is neither asked about nor marked", isJustStopped, `asked ${fleet.asked.length} time(s); ${JSON.stringify(snapshotOf(fleet.task("late")))}`);
  const polling = fleet.poll();
  await waitUntil("the writer to think about the first slow task", () => fleet.timesAsked(titles.late) === 1);
  await fleet.orchestrator.startTasks(["late"]);
  gates.late.resolve();
  await waitUntil("the writer to think about the second slow task", () => fleet.timesAsked(titles.edited) === 1);
  await fleet.orchestrator.updateTask("edited", draftOf(fleet.task("edited"), "Colour the map in two shades. Done when: the sample test passes."));
  gates.edited.resolve();
  await polling;
  check("C4", "a task waiting to be tried again on its own is not marked when the writer leaves it", fleet.timesAsked(titles.retry) === 1 && !fleet.task("retrying").rescueGaveUp && fleet.task("retrying").isRetryable, `asked ${fleet.timesAsked(titles.retry)} time(s); ${JSON.stringify(snapshotOf(fleet.task("retrying")))}`);
  check("C4", "a task a person stopped is neither asked about nor marked", fleet.timesAsked(titles.person) === 0 && !fleet.task("by-person").rescueGaveUp, `asked ${fleet.timesAsked(titles.person)} time(s); ${JSON.stringify(snapshotOf(fleet.task("by-person")))}`);
  check("C4", "an answer that comes after a person resumed the task does not mark it", fleet.task("late").stage !== "failed" && !fleet.task("late").rescueGaveUp, snapshotOf(fleet.task("late")));
  check("C4", "an answer about the text before a person's edit does not mark it", fleet.task("edited").stage === "failed" && !fleet.task("edited").rescueGaveUp, snapshotOf(fleet.task("edited")));
}

async function checkShadow(): Promise<void> {
  const titles = { left: "Print the label", error: "Scan the label" };
  const fleet = await startFleet({ name: "shadow", mode: "shadow", tasks: [stoppedTask("shadow-left", titles.left), stoppedTask("shadow-error", titles.error), stoppedTask("shadow-used", "Weigh the parcel")], rescues: { "shadow-used": { count: 3, handledStopAt: null } }, writers: { [titles.left]: leaves(), [titles.error]: timesOut } });
  for (let round = 0; round < 4; round++) await fleet.poll();
  const tasks = fleet.orchestrator.listTasks();
  check("C4", "in shadow mode no task is marked: left, writer error, and 3 rescues used", fleet.asked.length === 2 && tasks.every((task) => !task.rescueGaveUp && task.rescueFailures === 0), `4 checks, asked ${fleet.asked.length} time(s); ${JSON.stringify(tasks.map(snapshotOf))}`);
  const settings = fleet.orchestrator.listWorkers().find((worker) => worker.id === RESCUER_ID);
  if (!settings) throw new Error("The Task Rescue Worker is not listed");
  await fleet.orchestrator.saveWorkerSettings({ id: RESCUER_ID, isEnabled: true, mode: "merge", projectIds: [], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 });
  await fleet.poll();
  check("C4", "a stop only seen in shadow mode is looked at again once the worker acts", fleet.timesAsked(titles.left) === 2 && fleet.task("shadow-left").rescueGaveUp?.code === "left" && fleet.task("shadow-used").rescueGaveUp?.code === "out-of-rescues", tasksById(fleet));
}

function tasksById(fleet: Fleet): Fields {
  return Object.fromEntries(fleet.orchestrator.listTasks().map((task) => [task.id, task.rescueGaveUp?.code ?? null]));
}

function draftOf(task: Task, description: string): Parameters<RunOrchestrator["updateTask"]>[1] {
  const { title, goal, acceptance, mode, priority, risk, dependsOn, targetBranch, parentId, integrationBranch } = task;
  return { title, description, goal, acceptance, mode, priority, risk, dependsOn, targetBranch, parentId, integrationBranch };
}

async function checkTakenUpAgain(usedUp: Fleet): Promise<void> {
  const titles = { answered: "List the shops", edited: "Count the shops" };
  const fleet = await startFleet({ name: "taken-up", tasks: [stoppedTask("answered", titles.answered), stoppedTask("edited", titles.edited)], writers: { [titles.answered]: leaves(), [titles.edited]: async (context) => (context.description.includes("open shops") ? answer("retry", "Yêu cầu mới đã rõ.") : leaves()(context)) } });
  await fleet.poll();
  const ownPipe = `${pipe}-taken-up`;
  const server = await startIpcServer(ownPipe, createRequestHandlers(fleet.orchestrator, () => undefined), () => undefined);
  const before = { answered: snapshotOf(fleet.task("answered")), edited: snapshotOf(fleet.task("edited")) };
  await requestDaemon(ownPipe, "answerTask", { taskId: "answered", note: "List only the open shops." });
  await waitUntil("a run of the answered task", () => fleet.orchestrator.listRuns().some((run) => run.taskId === "answered" && run.status === "running"));
  const answered = fleet.task("answered");
  check("C7", "answering clears the mark and the task runs", before.answered.rescueGaveUp !== null && !answered.rescueGaveUp && answered.stage === "developing", { before: before.answered, after: snapshotOf(answered) });
  await requestDaemon(ownPipe, "updateTask", { taskId: "edited", draft: draftOf(fleet.task("edited"), "Count the open shops. Done when: the sample test passes.") });
  const edited = snapshotOf(fleet.task("edited"));
  check("C7", "editing clears the mark and leaves the task waiting for rescue, not running", before.edited.rescueGaveUp !== null && edited.rescueGaveUp === null && edited.stage === "failed", { before: before.edited, after: edited });
  await fleet.poll();
  check("C7", "the worker looks at the edited task again and rescues it", fleet.timesAsked(titles.edited) === 2 && fleet.task("edited").stage !== "failed", `asked ${fleet.timesAsked(titles.edited)} time(s); ${JSON.stringify(snapshotOf(fleet.task("edited")))}`);
  await server.close();

  const beforeResume = snapshotOf(usedUp.task("three-rescues"));
  await requestDaemon(pipe, "startTasks", { taskIds: ["three-rescues"] });
  await waitUntil("a run of the resumed task", () => usedUp.orchestrator.listRuns().some((run) => run.taskId === "three-rescues" && run.status === "running"));
  const resumed = usedUp.task("three-rescues");
  check("C7", "resuming clears the mark and the task runs", beforeResume.rescueGaveUp !== null && !resumed.rescueGaveUp && resumed.stage === "planning", { before: beforeResume, after: snapshotOf(resumed) });
  await usedUp.failRunOf("three-rescues");
  await usedUp.poll();
  const again = usedUp.task("three-rescues");
  check("C7", "when it stops again it is rescued again, counting from zero, and the old rescues are kept", !again.rescueGaveUp && again.stage !== "failed" && usedUp.asked.at(-1)?.attempt === 1 && again.rescueAttempts?.length === 4, `rescue attempt ${usedUp.asked.at(-1)?.attempt}; ${JSON.stringify(snapshotOf(again))}`);
}

function isolatedEnvironment(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_"));
  return { ...Object.fromEntries(inherited), AGENT_FLEET_DATA_DIR: join(work, "mcp"), AGENT_FLEET_PIPE: pipe };
}

interface McpReply {
  result: { isError?: boolean; content: { text: string }[] };
}

async function startMcp() {
  const server: ChildProcess = spawn(process.execPath, [MCP_MAIN], { env: isolatedEnvironment(), stdio: ["pipe", "pipe", "ignore"] });
  const { stdin, stdout } = server;
  if (!stdin || !stdout) throw new Error("The MCP server has no stdio");
  const pending = new Map<number, (reply: McpReply) => void>();
  createInterface({ input: stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let nextId = 1;
  const request = (method: string, params: Fields) =>
    new Promise<McpReply>((done) => {
      const id = nextId++;
      pending.set(id, done);
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
  const callTool = async (name: string, args: Fields) => {
    const { result } = await request("tools/call", { name, arguments: args });
    const text = result.content[0]?.text ?? "";
    if (result.isError) throw new Error(`${name}: ${text}`);
    return JSON.parse(text);
  };
  const stop = async () => {
    const ended = new Promise((done) => server.once("exit", done));
    server.kill();
    await ended;
  };
  return { callTool, stop };
}

async function checkMcp(): Promise<void> {
  const { callTool, stop } = await startMcp();
  try {
    const marked = await callTool("get_task", { task_id: "three-rescues" });
    check("C8", "get_task returns the root cause, what to decide and each rescue", marked.rescueGaveUp?.rootCause === ROOT_CAUSE && marked.rescueGaveUp.rescues === 3 && marked.rescueAttempts.length === 3 && marked.next.includes(ROOT_CAUSE), { rescueGaveUp: marked.rescueGaveUp, rescueAttempts: marked.rescueAttempts, next: marked.next });
    const listed: { taskId: string; rescueGaveUp: { rootCause: string } | null }[] = await callTool("list_tasks", {});
    const others = listed.filter((task) => task.taskId !== "three-rescues");
    check("C8", "list_tasks returns it for the marked task and null for the others", listed.find((task) => task.taskId === "three-rescues")?.rescueGaveUp?.rootCause === ROOT_CAUSE && others.length === 2 && others.every((task) => task.rescueGaveUp === null), listed.map(({ taskId, rescueGaveUp }) => ({ taskId, rescueGaveUp })));
    const other = await callTool("get_task", { task_id: "other-task" });
    check("C8", "get_task on another task has no mark", other.rescueGaveUp === null && other.rescueAttempts.length === 0, { rescueGaveUp: other.rescueGaveUp, rescueAttempts: other.rescueAttempts });
  } finally {
    await stop();
  }
}

async function checkOldState(): Promise<void> {
  const old = stoppedTask("old-used-up", "Archive the orders");
  const waiting = stoppedTask("old-waiting", "Delete the orders", { stage: "on-hold", isHeld: true, failureReason: null });
  const fleet = await startFleet({ name: "old", tasks: [old, waiting], rescues: { "old-used-up": { count: 3, handledStopAt: String(old.updatedAt) } } });
  const loaded = fleet.orchestrator.listTasks();
  check("C9", "an old state file without the fields loads with defaults", !("rescueGaveUp" in old) && loaded.length === 2 && loaded.every((task) => task.rescueGaveUp === null && task.rescueFailures === 0 && task.rescueAttempts?.length === 0), loaded.map(snapshotOf));
  await fleet.poll();
  const mark = fleet.task("old-used-up").rescueGaveUp;
  check("C9", "a task abandoned before this version is looked at once more and gets its mark", mark?.code === "out-of-rescues" && mark.rescues === 3, mark);
  const restarted = await startFleet({ name: "old" });
  await restarted.poll();
  check("C9", "the mark survives a restart and the worker still leaves the task alone", JSON.stringify(restarted.task("old-used-up").rescueGaveUp) === JSON.stringify(mark) && restarted.asked.length === 0, restarted.task("old-used-up").rescueGaveUp);
  const standing = (task: Task) => standingOf({ url: "https://fake.invalid/pr/1", projectId: PROJECT_ID, review: null, landing: null, worker: null, fixTasks: [task], rescuerActs: true }).kind;
  const abandoned = restarted.task("old-used-up");
  check("C9", "a pull request waits for a fix task that will be rescued, not for one the worker gave up on", standing({ ...abandoned, rescueGaveUp: null }) === "waiting" && standing(abandoned) === "needs-person", `waiting for rescue: ${standing({ ...abandoned, rescueGaveUp: null })}; given up: ${standing(abandoned)}`);
}

async function takeShots(folder: string): Promise<void> {
  const { buildAppWhenOutdated, sleep, waitUntil: waitForPage, withIsolatedApp } = await import("../lib/app-harness.mjs");
  await buildAppWhenOutdated();
  clock = Date.now();
  const at = (offsetMs: number) => new Date(clock + offsetMs).toISOString();
  const causes = [ROOT_CAUSE, "Agent làm theo quy tắc nhập thì bài kiểm của quy tắc xuất lỗi.", "Hai bài kiểm vẫn lỗi sau khi viết lại cách chứng minh."];
  const attempts = [
    { at: at(-6 * HOUR_MS), verdict: "decide", stoppedBecause: causes[0], reason: "Chọn giữ quy tắc nhập vì task mô tả kỹ hơn." },
    { at: at(-4 * HOUR_MS), verdict: "rewrite-proof", stoppedBecause: causes[1], reason: "Cách chứng minh cũ đòi thứ agent không tạo được." },
    { at: at(-2 * HOUR_MS), verdict: "retry", stoppedBecause: causes[2], reason: "Lỗi có vẻ tạm thời nên cho chạy lại." },
  ];
  const mark = { code: "out-of-rescues", rootCause: ROOT_CAUSE, why: `Worker đã cứu 3 lần mà task vẫn dừng, và task chưa có code nào để mở pull request. Lần dừng gần nhất: ${causes[2]}`, needed: "Chọn giữ quy tắc nhập hay quy tắc xuất.", rescues: 3, at: at(-HOUR_MS) };
  const createState = ({ projects }: { projects: { id: string }[] }) => ({
    runs: [],
    agents: [{ id: "a", name: "Sample developer", role: "dev", model: null, skills: [], instructions: "", projectIds: [projects[0]?.id], commandAllowlist: ["*"] }],
    tasks: [
      stoppedTask("gave-up", "Import the price list", { ...diagnosed, description: "Tóm tắt: Cửa hàng nhập được bảng giá mới từ file.\n\nDone when:\n- The price list is imported", rescueAttempts: attempts, rescueGaveUp: mark, updatedAt: at(-HOUR_MS) }),
      stoppedTask("retrying", "Send the receipt again", { isRetryable: true, retryCount: 1, nextAttemptAt: at(HOUR_MS), failureKind: "environment", failureReason: "environment: The mail service did not answer", failureSummary: "Dịch vụ gửi thư chưa trả lời." }),
      stoppedTask("waiting-rescue", "Round the tax to cents", { failureSummary: "Hai bài kiểm vẫn lỗi." }),
    ],
  });
  await withIsolatedApp({ name: "rescue-gave-up-app", projects: [{ id: PROJECT_ID, name: "sample-shop" }], createState, shotsDir: folder, viewport: { width: 1500, height: 760 } }, async ({ page }) => {
    await page.click("tab-tasks");
    await waitForPage("the task cards", () => page.exists("task-item"));
    const places = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid="task-item"]')].map((card) => [card.dataset.taskId, [card.closest(".task-column").dataset.testid, card.closest(".task-group").dataset.testid].join(" > ")]))`);
    const card = await page.evaluate(`document.querySelector('[data-task-id="gave-up"] [data-testid="task-status-line"]').textContent`);
    const expected = { "gave-up": "task-column-needs-you > task-group-rescue-gave-up", retrying: "task-column-working > task-group-retrying", "waiting-rescue": "task-column-working > task-group-retrying" };
    check("C5", "each task is in its group and column", Object.entries(expected).every(([id, place]) => places[id] === place), places);
    check("C5", "the card says what is going on and what to do", card.includes("Rescue đã bỏ task này.") && card.includes("Mở task xem lý do rồi chọn cách làm."), card);
    await sleep(300);
    await page.shoot("board");
    await page.evaluate(`document.querySelector('[data-task-id="gave-up"]').click()`);
    await waitForPage("the rescue record", () => page.exists("task-rescue-gave-up"));
    const record = await page.text("task-rescue-gave-up");
    const toDecide = await page.text("needs-person");
    check("C5", "the task page shows the root cause and what to decide", record.includes(ROOT_CAUSE) && toDecide.includes(mark.needed), { record, toDecide });
    check("C6", "the detail shows the root cause, why the worker stopped and each of the 3 rescues", [ROOT_CAUSE, mark.why, ...attempts.flatMap((attempt) => [attempt.stoppedBecause ?? "", attempt.reason])].every((text) => record.includes(text)) && (await page.evaluate(`document.querySelectorAll('[data-testid="task-rescue-attempt"]').length`)) === 3, record);
    await page.resize(1200, 1300, "light");
    await page.shoot("detail");
    await page.resize(1200, 1300, "dark");
    await page.shoot("detail-dark");
  });
  console.log(`Screenshots in ${folder}`);
}

const usedUp = await checkUsedUp();
const server = await startIpcServer(pipe, createRequestHandlers(usedUp.orchestrator, () => undefined), () => undefined);
await checkMcp();
await checkLeft();
await checkErrors();
await checkNotMarked();
await checkShadow();
await checkTakenUpAgain(usedUp);
await checkOldState();
await server.close();
if (shotsDir) await takeShots(shotsDir);

rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
