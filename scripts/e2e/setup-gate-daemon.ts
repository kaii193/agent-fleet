import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { DaemonNotification, PullRequestReview, RunEvent, Task, WorkerSettings } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { ghPullRequestSource } from "../../packages/daemon/src/pr-source.ts";
import type { PullRequestSource } from "../../packages/daemon/src/pr-reviewer.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";
import { DEFAULT_ANTI_STUCK, mergePersonTodos } from "../../packages/shared/src/index.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { AFTER_MERGE_LOGIN, bodyWithBoxes, changePullRequest, createFakeRepository, FAILING_CI, FAKE_GH, ghCallsOf, NOTE, openPullRequest, PENDING_CI, pullRequestIn, readLedger, SETUP_AFTER_WORDING, SETUP_KEY, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRendererImport = specifier.startsWith("./") && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/renderer/src/");
    return nextResolve(isRendererImport ? `${specifier}.ts` : specifier, context);
  },
});
const { groupKeyOf } = await import("../../packages/app/src/renderer/src/board-groups.ts");
const { collectPullRequestData } = await import("../../packages/app/src/renderer/src/board-pull-requests.ts");
const { personActionOf } = await import("../../packages/app/src/renderer/src/task-detail-model.ts");
const { makeTask } = await import("../../packages/app/src/renderer/src/sample-task.ts");

const SHOP = "p-shop";
const WEB = "p-web";
const FLOW_TITLE = "Bản đồ cửa hàng";
const FLOW_CRITERION = "Khách mở trang Cửa hàng thấy bản đồ";
const WAIT_MS = 60_000;
const MCP_MAIN = join(import.meta.dirname, "..", "..", "packages", "mcp", "src", "main.ts");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const HELD_TITLES = /Fix |Resolve conflicts|Slow review/;
const PLANNER_TODOS = [SETUP_KEY, AFTER_MERGE_LOGIN];
const DEVELOPER_TODOS = ["[before-merge] thêm khoá `map_api_key` vào .env của server staging.", "[note] Đã giữ trang cũ", "[after-merge] khi merge, đăng nhập trên môi trường thật"];
const QC_TODOS = ["[before-merge]  Thêm khoá  MAP_API_KEY, vào .env của server staging!", "[note] None", "[note] đã giữ trang cũ."];
const listOf = (todos: readonly string[]) => todos.map((todo) => `- ${todo}`).join("\n");

const LANDED = { projectId: SHOP, autoMerge: false, state: "open" as const, note: null, settledAt: null };

function doneTask(id: string, number: number, overrides: Partial<Task> = {}, projectId = SHOP): Task {
  const at = new Date().toISOString();
  return makeTask({ id, homeProjectId: projectId, title: `Task ${id}`, stage: "done", criteria: ["It works"], reviewVerdict: "clear", createdAt: at, updatedAt: at, landings: [{ ...LANDED, projectId, branch: `feat/pr-${number}`, prUrl: urlOf(number), openedAt: at }], ...overrides });
}

function writeProofPlan(text: string): void {
  const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1];
  const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1];
  if (planPath) writeFileSync(planPath, `# Plan\n\n## Tiêu chí\n- ${FLOW_CRITERION} — Bằng chứng: Script in trang\n\n## Decisions\n- None\n\n## Cần người làm\n${listOf(PLANNER_TODOS)}\n`);
  if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [["shop"]] }));
}

function writeDevelopment(text: string, worktree: string): void {
  writeFileSync(join(worktree, "map.txt"), "map\n");
  const proofFolder = /real evidence saved in (.+?), the way/.exec(text)?.[1];
  if (!proofFolder) return;
  mkdirSync(proofFolder, { recursive: true });
  writeFileSync(join(proofFolder, "proof.md"), `# Proof\n\n## Cần người làm\n${listOf(DEVELOPER_TODOS)}\n`);
}

function writeReview(text: string): void {
  const reviewPath = /Write your report to exactly (.+?\.md)\./.exec(text)?.[1];
  if (!reviewPath) return;
  const proof = `## Tiêu chí hoàn thành\n\n### 1. ${FLOW_CRITERION}\n\n**Kết quả:** Đạt\n\n**Đã thử:** mở trang.\n\n**Bằng chứng:**\n\n\`\`\`\nmap\n\`\`\`\n\n<sub>Lệnh: \`node -e "console.log('map')"\`</sub>\n\n`;
  writeFileSync(reviewPath, `# Review\n\n${proof}## Cần người làm\n${listOf(QC_TODOS)}\n\nSummary: Ổn.\nVerdict: clear\n`);
}

function writePullRequestReview(text: string): void {
  const reportPath = /Write your report to exactly (.+?\.md)\./.exec(text)?.[1];
  const title = /pull request #\d+ "([^"]+)"/.exec(text)?.[1] ?? "";
  if (!reportPath) return;
  const claimed = [SETUP_KEY, SETUP_AFTER_WORDING, "Chạy script kiểm giá"];
  const isBlocking = title.includes("Blocking");
  writeFileSync(reportPath, `# Review\n\n## Manual checks done\n${listOf(claimed)}\n\nSummary: ${isBlocking ? "Trang sập khi giỏ hàng rỗng." : "Thay đổi ổn."}\nVerdict: ${isBlocking ? "blocking" : "clear"}\n`);
}

function actAs(role: string, text: string, worktree: string): string {
  if (role === "supervise") return "Risk: low\nCommit: feat(shop): show the store map\nIssue: not-required\nReasons: clear";
  if (role === "plan") writeProofPlan(text);
  if (role === "dev") writeDevelopment(text, worktree);
  if (role === "review") writeReview(text);
  if (role === "pr") writePullRequestReview(text);
  return role === "dev" ? "Goal: met — it works" : "done";
}

const heldRuns: Array<{ prompt: string; release: () => void }> = [];
const promptsByRole = new Map<string, string>();

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  const worktree = input.cwd;
  const role = basename(worktree).split("-")[0] ?? "";
  const promptFile = input.args[input.args.indexOf("--append-system-prompt-file") + 1] ?? "";
  const text = `${input.prompt}\n${input.args.includes("--append-system-prompt-file") ? readFileSync(promptFile, "utf8") : ""}`;
  promptsByRole.set(role, text);
  const title = /(?:agent-fleet task|pull request #\d+) "([^"]+)"/.exec(text)?.[1] ?? "";
  const complete = () => {
    const resultText = actAs(role, text, worktree);
    input.onEvent({ kind: "session-started", sessionId: `s-${basename(worktree)}`, cwd: worktree, model: "fake" });
    if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: the criteria" });
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s-${basename(worktree)}`, numTurns: 1, totalCostUsd: 0, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  };
  if (HELD_TITLES.test(title) && role !== "supervise") heldRuns.push({ prompt: title, release: complete });
  else setTimeout(complete, 50);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

interface Fleet {
  orchestrator: RunOrchestrator;
  shop: FakeRepository;
  web: FakeRepository;
  statePath: string;
  notifications: DaemonNotification[];
  source: { listMine: PullRequestSource["listMine"] };
  failNextSaves: { count: number };
}

async function startFleet(work: string, state: (shop: FakeRepository, web: FakeRepository) => object): Promise<Fleet> {
  const shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const web = createFakeRepository(join(work, "web-github"), join(work, "web"));
  const statePath = join(work, "state.json");
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  const agents = [
    { ...agent, id: "planner", name: "Planner", role: "plan" },
    { ...agent, id: "dev", name: "Dev", role: "dev", projectIds: [SHOP, WEB] },
    { ...agent, id: "reviewer", name: "Reviewer", role: "review" },
  ];
  const step = (role: string, agentId: string) => ({ role, agentId, waitForApproval: false });
  const workflows = [
    { id: "quick", name: "Quick", steps: [step("dev", "dev")] },
    { id: "full", name: "Full", steps: [step("plan", "planner"), step("dev", "dev"), step("review", "reviewer")] },
  ];
  const settingsOf = (projectId: string) => ({ projectId, linkPaths: [], setupCommands: [], gates: [], reviewRounds: 20, landing: "pr-auto-merge", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false, codeReview: false } });
  const projects = [{ id: SHOP, name: "shop", repoPath: shop.repoPath }, { id: WEB, name: "web", repoPath: web.repoPath }];
  writeFileSync(statePath, JSON.stringify({ workspaces: [], projects, runs: [], agents, workflows, repositorySettings: [settingsOf(SHOP), settingsOf(WEB)], ...state(shop, web) }));
  const store = new StateStore(statePath);
  const notifications: DaemonNotification[] = [];
  const events = new Map<string, RunEvent[]>();
  const failNextSaves = { count: 0 };
  const source = { listMine: ghPullRequestSource.listMine };
  let idCounter = 0;
  const orchestrator = await RunOrchestrator.create({
    store: {
      load: () => store.load(),
      save: async (next) => {
        if (failNextSaves.count > 0) {
          failNextSaves.count -= 1;
          throw new Error("The disk is full");
        }
        await store.save(next);
      },
    },
    runLog: {
      append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
      close: async () => undefined,
      read: async (runId: string) => events.get(runId) ?? [],
    },
    git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async () => "" },
    startRun: fakeClaude,
    computeWorktreeDiff,
    deleteWorktree: deleteRunWorktree,
    gather: systemGatherGit,
    autoGather: false,
    issueReader: { listLabeledIssues: async () => [] },
    issuePollMinutes: 0,
    prepareWorktree: prepareRunWorktree,
    schedulerIntervalMs: 0,
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(work, "sweeps") },
    storage: {
      sizes: async () => ({ dataDir: work, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
      removeRunFiles: async () => undefined,
      removeTaskFiles: async () => undefined,
      clearSweepReports: async () => 0,
      clearDaemonLog: async () => undefined,
    },
    landingGit: systemLandingGit,
    contextFiles: new RunContextWriter(join(work, "run-contexts")),
    skills: { listSkills: async () => [] },
    tasksRoot: join(work, "tasks"),
    agent: { executable: "claude", allowedTools: ["Read"], maxTurns: null, maxBudgetUsd: null, model: null },
    maxConcurrentRuns: 12,
    notify: (notification) => void notifications.push(notification),
    reportError: (message, error) => console.log("  reportError:", message, error instanceof Error ? error.message.slice(0, 200) : error),
    now: () => new Date(),
    createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
    pullRequests: { source: { ...ghPullRequestSource, listMine: (repoPath) => source.listMine(repoPath) }, intervalMinutes: 60, dataDir: work },
    writeFixTask: async (context) => ({ canFix: true, blocker: null, title: `Fix #${context.number}`, description: "Fix it.", goal: null }),
  });
  return { orchestrator, shop, web, statePath, notifications, source, failNextSaves };
}

const MERGE_WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 6 };

function taskOf({ orchestrator }: Fleet, id: string): Task {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`Task ${id} is gone`);
  return task;
}

function boardOf({ orchestrator }: Fleet, reviews: readonly PullRequestReview[] = orchestrator.listPullRequestReviews()) {
  const tasks = orchestrator.listTasks();
  const worker = orchestrator.listWorkers().find((candidate) => candidate.id === "pr-reviewer") ?? null;
  return { tasksById: new Map(tasks.map((task) => [task.id, task])), now: new Date(), rescuerActs: false, pullRequests: collectPullRequestData(tasks, reviews, worker) };
}

function placeOf(fleet: Fleet, id: string, reviews?: readonly PullRequestReview[]): { group: string; action: string | null } {
  const board = boardOf(fleet, reviews);
  return { group: groupKeyOf(taskOf(fleet, id), board), action: personActionOf(taskOf(fleet, id), board) };
}

const reviewOf = ({ orchestrator }: Fleet, number: number) => orchestrator.listPullRequestReviews().find((review) => review.url === urlOf(number));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function waitFor(what: string, isTrue: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (isTrue()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function poll(fleet: Fleet): Promise<void> {
  await fleet.orchestrator.reviewPullRequestsNow(undefined);
  await waitFor("the reviews to end", () => fleet.orchestrator.listPullRequestReviews().every((review) => review.reviewRunId === null || review.title.includes("Slow review")));
  await fleet.orchestrator.reviewPullRequestsNow(undefined);
}

async function checkMergeGate(fleet: Fleet, check: Check): Promise<void> {
  const { shop, orchestrator } = fleet;
  await poll(fleet);
  const setup = placeOf(fleet, "setup");
  check("1. a green, clearly reviewed pull request with one open setup is not merged", pullRequestIn(shop, 1).state === "OPEN" && reviewOf(fleet, 1)?.reviewVerdict === "clear" && reviewOf(fleet, 1)?.checks === "passing", `state=${pullRequestIn(shop, 1).state} CI=${reviewOf(fleet, 1)?.checks} review=${reviewOf(fleet, 1)?.reviewVerdict} decision=${reviewOf(fleet, 1)?.decision}`);
  check("1. its task is in Waiting for setup and names the work, also when the wording says 'sau khi deploy' and the review agent claims it did it", setup.group === "setup" && setup.action?.includes("Mở cổng 8443") === true, JSON.stringify(setup));

  const merged = pullRequestIn(shop, 2);
  check("6. a pull request with only after-merge work and notes is merged", merged.state === "MERGED", `state=${merged.state}\n--- description of #2 ---\n${merged.body}\n---`);

  const wouldMerge = fleet.notifications.flatMap((entry) => (entry.notification === "pull-request-reviews-updated" ? [entry.reviews] : [])).find((reviews) => reviews.some((review) => review.url === urlOf(2) && review.decision === "would-merge"));
  for (const [id, group, what] of [["pending", "waiting-merge", "CI is still running"], ["slow", "waiting-merge", "it is being reviewed"], ["fix-ci", "waiting-fix", "a task fixes its CI"], ["fix-review", "waiting-fix", "a task fixes the review findings"], ["fix-conflict", "waiting-fix", "a task resolves its conflicts"]] as const) {
    const place = placeOf(fleet, id);
    check(`3. ${group === "waiting-fix" ? "Waiting for fix" : "Waiting for merge"} while ${what}`, place.group === group && place.action === null, JSON.stringify(place));
  }
  const aboutToMerge = wouldMerge ? groupKeyOf(doneTask("after-only", 2), boardOf(fleet, wouldMerge)) : "never seen";
  check("3. Waiting for merge when the worker merges it next", aboutToMerge === "waiting-merge", aboutToMerge);
  check("2. criteria not proven: Pull request needs you", placeOf(fleet, "unproven").group === "pull-request" && pullRequestIn(shop, 7).state === "OPEN", JSON.stringify(placeOf(fleet, "unproven")));

  await waitFor("three fix tasks at work", () => heldRuns.filter((run) => run.prompt !== "Slow review").length === 3);
  for (const run of orchestrator.listRuns().filter((candidate) => candidate.taskId && candidate.status === "running")) await orchestrator.stopRun(run.id);
  await waitFor("the fix tasks to stop", () => orchestrator.listTasks().filter((task) => task.fixesPullRequest).every((task) => task.stage === "failed"));
  await poll(fleet);
  for (const [id, reason, expected] of [["fix-ci", "CI fails", "unit tests"], ["fix-review", "the review blocks", "giỏ hàng rỗng"], ["fix-conflict", "it conflicts", "Conflicts with main"]] as const) {
    const place = placeOf(fleet, id);
    check(`2. ${reason} and no task fixes it: Pull request needs you`, place.group === "pull-request" && place.action?.includes(expected) === true, JSON.stringify(place));
  }
}

async function checkConfirmation(fleet: Fleet, check: Check): Promise<void> {
  const { shop, orchestrator, statePath } = fleet;
  for (const [number, id, reason] of [[4, "fix-ci", "CI fails"], [5, "fix-review", "the review blocks"], [6, "fix-conflict", "it conflicts"]] as const) {
    changePullRequest(shop, number, { body: bodyWithBoxes([SETUP_KEY]) });
    await poll(fleet);
    const before = placeOf(fleet, id).group;
    await orchestrator.confirmPullRequestSetup(urlOf(number), [SETUP_KEY]);
    await poll(fleet);
    const entry = pullRequestIn(shop, number);
    check(`9. setup confirmed but ${reason}: still not merged`, before === "setup" && entry.state === "OPEN" && entry.body.includes(`- [x] ${SETUP_KEY}`), `group ${before} -> ${placeOf(fleet, id).group}, decision=${reviewOf(fleet, number)?.decision}, state=${entry.state}`);
  }

  const seen = [SETUP_KEY, SETUP_AFTER_WORDING];
  const before = `Intro\r\n- [ ] ${SETUP_KEY}\r\n\r\n## Cần người làm\r\n- [ ] ${SETUP_KEY}\r\n- [x] Đã xong\r\n\r\n## Khác\r\n- [ ] Ô không thuộc setup\r\n\r\n## Cần người làm\r\n* [ ] ${SETUP_AFTER_WORDING}  \r\n- [ ] ${AFTER_MERGE_LOGIN}\r\n`;
  const expected = before.replace(`làm\r\n- [ ] ${SETUP_KEY}`, `làm\r\n- [x] ${SETUP_KEY}`).replace(`* [ ] ${SETUP_AFTER_WORDING}`, `* [x] ${SETUP_AFTER_WORDING}`);
  changePullRequest(shop, 1, { body: before });
  await poll(fleet);
  const startedAt = new Date().toISOString();
  await orchestrator.confirmPullRequestSetup(urlOf(1), seen);
  const after = pullRequestIn(shop, 1).body;
  check("8. only the setup boxes are ticked, every other byte stays", after === expected, `\n--- before ---\n${before}\n--- after ---\n${after}\n---`);
  const saved = JSON.parse(readFileSync(statePath, "utf8")) as { setupConfirmations: Array<{ url: string; items: string[]; confirmedBy: string; confirmedAt: string }> };
  const record = saved.setupConfirmations.find((entry) => entry.url === urlOf(1));
  const isRecordRight = record?.confirmedBy === userInfo().username && (record?.confirmedAt ?? "") >= startedAt && JSON.stringify(record?.items) === JSON.stringify(seen);
  check("8. state.json says who confirmed what and when", isRecordRight, JSON.stringify({ ...record, confirmedBy: record?.confirmedBy === userInfo().username ? "<the Windows user running the daemon>" : record?.confirmedBy }));
  check("8. confirming does not merge by itself", pullRequestIn(shop, 1).state === "OPEN" && placeOf(fleet, "setup").group === "waiting-merge", JSON.stringify(placeOf(fleet, "setup")));
  await poll(fleet);
  check("8. the next check merges it", pullRequestIn(shop, 1).state === "MERGED", pullRequestIn(shop, 1).state);
}

async function checkGitHubSide(fleet: Fleet, check: Check): Promise<void> {
  const { shop, orchestrator } = fleet;
  const before = placeOf(fleet, "ticked").group;
  changePullRequest(shop, 8, { body: pullRequestIn(shop, 8).body.replace("- [ ]", "- [x]"), checks: PENDING_CI });
  await poll(fleet);
  check("10. boxes ticked on GitHub: the card leaves Waiting for setup at the next check", before === "setup" && placeOf(fleet, "ticked").group === "waiting-merge", `${before} -> ${placeOf(fleet, "ticked").group}`);

  const bodyBefore = pullRequestIn(shop, 9).body;
  const refusal = await orchestrator.confirmPullRequestSetup(urlOf(9), [SETUP_KEY]).then(() => "accepted", messageOf);
  const isUnrecorded = !orchestrator.listSetupConfirmations().some((entry) => entry.url === urlOf(9));
  check("10. GitHub refuses the update: an error, nothing recorded, the card stays", refusal.includes("HTTP 403") && isUnrecorded && pullRequestIn(shop, 9).body === bodyBefore && placeOf(fleet, "refused").group === "setup", `${refusal} · group=${placeOf(fleet, "refused").group}`);

  changePullRequest(shop, 9, { refuseWrite: false, body: bodyWithBoxes([SETUP_KEY, "[before-merge] Ô thêm sau khi hộp xác nhận đã mở"]) });
  await orchestrator.confirmPullRequestSetup(urlOf(9), [SETUP_KEY]);
  check("8. a box added after the person looked stays open and still blocks", pullRequestIn(shop, 9).body.includes("- [ ] [before-merge] Ô thêm sau") && placeOf(fleet, "refused").group === "setup", JSON.stringify(placeOf(fleet, "refused")));
  const gone = await orchestrator.confirmPullRequestSetup(urlOf(9), ["Một ô không còn trong mô tả"]).then(() => "accepted", messageOf);
  const unknown = await orchestrator.confirmPullRequestSetup(urlOf(999), [SETUP_KEY]).then(() => "accepted", messageOf);
  check("8. an item no longer in the description, or an unknown pull request, is refused", gone.includes("description changed") && unknown.includes("does not know"), `${gone} | ${unknown}`);

  const listNow = fleet.source.listMine;
  let letListingEnd: () => void = () => undefined;
  const isReleased = new Promise<void>((done) => {
    letListingEnd = done;
  });
  let isListed = false;
  fleet.source.listMine = async (repoPath) => {
    const listed = await listNow(repoPath);
    isListed = true;
    await isReleased;
    return listed;
  };
  const running = orchestrator.reviewPullRequestsNow(undefined);
  await waitFor("the old listing", () => isListed);
  await orchestrator.confirmPullRequestSetup(urlOf(9), ["[before-merge] Ô thêm sau khi hộp xác nhận đã mở"]);
  fleet.source.listMine = listNow;
  letListingEnd();
  await running;
  check("8. a check that was already reading GitHub does not bring confirmed boxes back", reviewOf(fleet, 9)?.manualChecks.length === 0 && placeOf(fleet, "refused").group !== "setup", JSON.stringify({ open: reviewOf(fleet, 9)?.manualChecks, group: placeOf(fleet, "refused").group }));

  changePullRequest(shop, 10, { checks: PENDING_CI });
  fleet.failNextSaves.count = 1;
  const failed = await orchestrator.confirmPullRequestSetup(urlOf(10), [SETUP_KEY]).then(() => "accepted", messageOf);
  await orchestrator.confirmPullRequestSetup(urlOf(10), [SETUP_KEY]);
  const saved = JSON.parse(readFileSync(fleet.statePath, "utf8")) as { setupConfirmations: Array<{ url: string }> };
  check("11. a pull request without a task is confirmed the same way, and again after a failed save", failed.includes("disk is full") && pullRequestIn(shop, 10).body.includes(`- [x] ${SETUP_KEY}`) && saved.setupConfirmations.some((entry) => entry.url === urlOf(10)) && !orchestrator.listTasks().some((task) => task.landings.some((landing) => landing.prUrl === urlOf(10))), failed);
}

async function checkWithoutWorker(fleet: Fleet, check: Check): Promise<void> {
  const { web, orchestrator } = fleet;
  const factReads = () => ghCallsOf(web).filter((call) => call.includes("body,isDraft,mergeable")).length;
  const readsBefore = factReads();
  for (let round = 0; round < 3; round++) await orchestrator.archiveTasks([]).then(() => orchestrator.pumpTasks());
  await sleep(1_500);
  check("2. outside the worker's scope Agent Fleet reads the description itself, and not again within five minutes", readsBefore > 0 && factReads() === readsBefore, `${readsBefore} -> ${factReads()} read(s) after three more rounds`);
  const outOfScope = placeOf(fleet, "out-of-scope");
  check("2. repository outside the worker's scope: Pull request needs you", outOfScope.group === "pull-request" && outOfScope.action?.includes("does not cover this repository") === true, JSON.stringify(outOfScope));
  const outsideSetup = placeOf(fleet, "outside-setup").group;
  await orchestrator.confirmPullRequestSetup(urlOf(102), [SETUP_KEY]);
  check("8. setup is confirmed the same way outside the worker's scope", outsideSetup === "setup" && placeOf(fleet, "outside-setup").group === "pull-request" && pullRequestIn(web, 102).body.includes(`- [x] ${SETUP_KEY}`), `${outsideSetup} -> ${placeOf(fleet, "outside-setup").group}`);

  await orchestrator.saveWorkerSettings({ ...MERGE_WORKER, mode: "shadow" });
  await poll(fleet);
  const shadow = placeOf(fleet, "ticked");
  check("2. worker in shadow mode: Pull request needs you", shadow.group === "pull-request" && shadow.action?.includes("shadow mode") === true, JSON.stringify(shadow));
  await orchestrator.saveWorkerSettings({ ...MERGE_WORKER, isEnabled: false });
  const off = placeOf(fleet, "ticked");
  check("2. worker off: Pull request needs you", off.group === "pull-request" && off.action?.includes("is off") === true, JSON.stringify(off));
}

async function checkWholeTask(fleet: Fleet, check: Check): Promise<void> {
  const { shop, orchestrator } = fleet;
  await orchestrator.saveWorkerSettings(MERGE_WORKER);
  const created = await orchestrator.createTask({ homeProjectId: SHOP, title: FLOW_TITLE, description: "Hiện bản đồ cửa hàng.", mode: { kind: "workflow", workflowId: "full" }, targetBranch: null, priority: "P1", integrationBranch: null, parentId: null, hold: false, dependsOn: [], risk: "low", goal: null });
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline && !["done", "failed"].includes(taskOf(fleet, created.id).stage)) {
    orchestrator.pumpTasks();
    await sleep(300);
  }
  const task = taskOf(fleet, created.id);
  const opened = readLedger(shop).at(-1);
  if (task.stage !== "done" || !opened) throw new Error(`The whole task ended ${task.stage}: ${task.failureReason ?? task.readinessNote}`);
  const written = [...PLANNER_TODOS, ...DEVELOPER_TODOS, ...QC_TODOS];
  const count = (pattern: RegExp) => (opened.body.match(pattern) ?? []).length;
  check("12. the same work from planner, developer and QC is in the pull request once", task.personTodos.length === 3 && count(/map_api_key/gi) === 1 && count(/đăng nhập trên môi trường thật/gi) === 1 && count(/giữ trang cũ/gi) === 1, `\n--- written by the three agents ---\n${listOf(written)}\n--- kept ---\n${listOf(task.personTodos)}\n---`);
  check("12. the most blocking label wins", JSON.stringify(mergePersonTodos(["[note] Thêm khoá A", "[after-merge] thêm khoá a!"], ["[before-merge] Thêm khoá  a"])) === JSON.stringify(["[before-merge] Thêm khoá  a"]));
  const isSplit = opened.body.includes(`## Cần người làm`) && opened.body.includes(`- [ ] ${SETUP_KEY}`) && opened.body.includes(`## Làm sau khi merge (không chặn merge)`) && opened.body.includes(`\n- ${AFTER_MERGE_LOGIN}`) && opened.body.includes("## Ghi chú của agent");
  check("6. the pull request keeps after-merge work in its own section that says it does not block", isSplit, `\n--- description of #${opened.number} ---\n${opened.body.slice(opened.body.indexOf("## Cần người làm"), opened.body.indexOf("<details>"))}\n---`);
  check("1. GitHub auto-merge is not turned on while setup is open", !opened.autoMerge && task.landings[0]?.autoMerge === false, `autoMerge=${opened.autoMerge} note=${task.landings[0]?.note}`);
  check("1. the new task waits for setup at once, before any check", placeOf(fleet, created.id).group === "setup", JSON.stringify(placeOf(fleet, created.id)));
  const areLabelsTaught = ["plan", "dev", "review"].every((role) => ["[before-merge]", "[after-merge]", "[note]"].every((label) => promptsByRole.get(role)?.includes(label)));
  check("12. planner, developer and QC are told the three labels", areLabelsTaught);
  await poll(fleet);
  const isHeld = pullRequestIn(shop, opened.number).state === "OPEN";
  await orchestrator.confirmPullRequestSetup(urlOf(opened.number), [SETUP_KEY]);
  await poll(fleet);
  orchestrator.pumpTasks();
  await waitFor("the task to see the merge", () => taskOf(fleet, created.id).landings.some((landing) => landing.state === "merged"));
  check("8. a whole task: held while setup is open, merged at the check after the confirmation, then Done", isHeld && pullRequestIn(shop, opened.number).state === "MERGED" && placeOf(fleet, created.id).group === "done", `held=${isHeld} state=${pullRequestIn(shop, opened.number).state} group=${placeOf(fleet, created.id).group}`);
}

async function checkOldData(work: string, check: Check): Promise<void> {
  const fleet = await startFleet(work, (shop) => {
    const sha = openPullRequest(shop, 1, "Old before", bodyWithBoxes(["Kiểm tra bảng giá trên máy in thật"]));
    openPullRequest(shop, 2, "Old after", bodyWithBoxes(["Sau khi merge: khởi động lại dịch vụ"]));
    openPullRequest(shop, 3, "Old done by agent", bodyWithBoxes(["Chạy script kiểm giá"]));
    const old = { id: `${SHOP}#1`, projectId: SHOP, repository: "shop", number: 1, title: "Old before", url: urlOf(1), baseRef: "main", headRef: "feat/pr-1", headSha: sha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: ["Kiểm tra bảng giá trên máy in thật"], reviewedSha: sha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Ổn.", reviewPath: null, reviewError: null, decision: "needs-human", reasons: [], checkedAt: new Date().toISOString() };
    writeFileSync(join(work, "pr-reviews.json"), JSON.stringify([old]));
    return { tasks: [doneTask("old-before", 1), doneTask("old-after", 2), doneTask("old-agent", 3)], workerSettings: [MERGE_WORKER] };
  });
  const oldState = JSON.parse(readFileSync(fleet.statePath, "utf8")) as { setupConfirmations: unknown[]; tasks: Task[] };
  check("13. a state file without the new fields loads and is saved with their defaults", fleet.orchestrator.listTasks().length === 3 && Array.isArray(oldState.setupConfirmations) && oldState.setupConfirmations.length === 0, JSON.stringify({ tasks: oldState.tasks.length, setupConfirmations: oldState.setupConfirmations }));
  await poll(fleet);
  check("13. an unlabelled line before merging holds the merge, as before", pullRequestIn(fleet.shop, 1).state === "OPEN" && reviewOf(fleet, 1)?.decision === "needs-human" && placeOf(fleet, "old-before").group === "setup", JSON.stringify(reviewOf(fleet, 1)?.reasons));
  check("13. an unlabelled line whose wording says after merging does not hold it, as before", pullRequestIn(fleet.shop, 2).state === "MERGED", JSON.stringify(reviewOf(fleet, 2)?.reasons));
  check("13. an unlabelled line the review agent did itself does not hold it, as before", pullRequestIn(fleet.shop, 3).state === "MERGED", JSON.stringify(reviewOf(fleet, 3)?.manualChecksDone));
}

async function listMcpTools(): Promise<string[]> {
  const server = spawn(process.execPath, [MCP_MAIN], { env: { ...process.env, AGENT_FLEET_PIPE: `\\\\.\\pipe\\agent-fleet-setup-gate-${process.pid}-none` }, stdio: ["pipe", "pipe", "ignore"] });
  const answers = new Map<number, (message: { result: { tools: Array<{ name: string }> } }) => void>();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message);
  });
  const request = (id: number, method: string, params: object) =>
    new Promise<{ result: { tools: Array<{ name: string }> } }>((done) => {
      answers.set(id, done);
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
    return (await request(2, "tools/list", {})).result.tools.map((tool) => tool.name);
  } finally {
    server.kill();
  }
}

export async function checkDaemon(check: Check): Promise<void> {
  process.env.AGENT_FLEET_GH = FAKE_GH;
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-setup-gate-"));
  try {
    const fleet = await startFleet(join(work, "main"), (shop, web) => {
      openPullRequest(shop, 1, "Store map", bodyWithBoxes([SETUP_AFTER_WORDING]));
      openPullRequest(shop, 2, "Only after merging", `${bodyWithBoxes([AFTER_MERGE_LOGIN, NOTE])}\n## Làm sau khi merge (không chặn merge)\n\n- [after-merge] Báo đội bán hàng\n`);
      openPullRequest(shop, 3, "Pending CI", "Nothing to do.", { checks: PENDING_CI });
      openPullRequest(shop, 4, "Failing CI", "Nothing to do.", { checks: FAILING_CI });
      openPullRequest(shop, 5, "Blocking review", "Nothing to do.");
      openPullRequest(shop, 6, "Conflicts", "Nothing to do.", { mergeable: "CONFLICTING" });
      openPullRequest(shop, 7, "Unproven", "Nothing to do.");
      openPullRequest(shop, 8, "Ticked on GitHub", bodyWithBoxes([SETUP_KEY]));
      openPullRequest(shop, 9, "Refused by GitHub", bodyWithBoxes([SETUP_KEY]), { refuseWrite: true });
      openPullRequest(shop, 10, "Opened by a person", bodyWithBoxes([SETUP_KEY]));
      openPullRequest(shop, 11, "Slow review", "Nothing to do.");
      openPullRequest(web, 101, "Out of scope", "Nothing to do.");
      openPullRequest(web, 102, "Out of scope with setup", bodyWithBoxes([SETUP_KEY]));
      const tasks = [doneTask("setup", 1), doneTask("after-only", 2), doneTask("pending", 3), doneTask("fix-ci", 4), doneTask("fix-review", 5), doneTask("fix-conflict", 6), doneTask("unproven", 7, { criteria: [], reviewVerdict: null }), doneTask("ticked", 8), doneTask("refused", 9), doneTask("slow", 11), doneTask("out-of-scope", 101, {}, WEB), doneTask("outside-setup", 102, {}, WEB)];
      return { tasks, workerSettings: [MERGE_WORKER] };
    });
    await checkMergeGate(fleet, check);
    await checkConfirmation(fleet, check);
    await checkGitHubSide(fleet, check);
    await checkWithoutWorker(fleet, check);
    await checkWholeTask(fleet, check);
    await checkOldData(join(work, "old"), check);
    const tools = await listMcpTools();
    check("14. no MCP tool confirms setup", tools.length > 0 && !tools.some((tool) => /confirm|setup/i.test(tool)), tools.join(", "));
  } finally {
    await deleteTemporaryFolder(work);
  }
}
