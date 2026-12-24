import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { RunEvent, Task, WorkerSettings } from "@agent-fleet/shared";
import { startIpcServer } from "../../packages/daemon/src/ipc-server.ts";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { ghPullRequestSource } from "../../packages/daemon/src/pr-source.ts";
import { createRequestHandlers } from "../../packages/daemon/src/request-handlers.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/index.ts";
import { changePullRequest, createFakeRepository, FAKE_GH, git, PASSING_CI, readLedger, type FakeRepository, type LedgerPullRequest } from "./setup-gate-samples.ts";

export const SHOP = "p-shop";
export const WEB = "p-web";
export const OTHER_TARGET = "dev";
const CRITERION = "Người dùng thấy thay đổi của task";
const STEP_DEADLINE_MS = 60_000;
const ROOT = resolve(import.meta.dirname, "..", "..");
const MCP_MAIN = join(ROOT, "packages", "mcp", "src", "main.ts");
const AS_PERSON = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
const MERGE_WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP, WEB], intervalMinutes: 60, agentId: null, maxParallelReviews: 6 };

export type DeveloperWork = (worktree: string) => Promise<void> | void;

export interface SeenRun {
  role: string;
  title: string;
  files: string[];
  prompt: string;
}

export interface ChainFleet {
  orchestrator: RunOrchestrator;
  shop: FakeRepository;
  web: FakeRepository;
  statePath: string;
  seenRuns: SeenRun[];
  developers: Map<string, DeveloperWork>;
  ignoreLaterErrors: () => void;
}

export interface TaskInput {
  title: string;
  dependsOn?: string[];
  workflowId?: "quick" | "full";
  waitForMerge?: boolean;
  homeProjectId?: string;
  targetBranch?: string | null;
  parentId?: string | null;
  integrationBranch?: string | null;
  goal?: string;
}

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
export const fileNameOf = (title: string): string => `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.txt`;

export function textFilesIn(directory: string): string[] {
  return readdirSync(directory).filter((name) => name.endsWith(".txt")).sort();
}

function writePlan(text: string, repositoryName: string): void {
  const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1];
  const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1];
  if (planPath) writeFileSync(planPath, `# Plan\n\n## Tiêu chí\n- ${CRITERION} — Bằng chứng: Script in file\n\n## Decisions\n- None\n`);
  if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [[repositoryName]] }));
}

function writeReport(role: string, text: string): void {
  const reportPath = /Write your report to exactly (.+?\.md)\./.exec(text)?.[1];
  if (!reportPath) return;
  const proof = `## Tiêu chí hoàn thành\n\n### 1. ${CRITERION}\n\n**Kết quả:** Đạt\n\n**Đã thử:** chạy script.\n\n**Bằng chứng:**\n\n\`\`\`\nok\n\`\`\`\n\n<sub>Lệnh: \`node -e "console.log('ok')"\`</sub>\n\n`;
  writeFileSync(reportPath, `# Review\n\n${role === "review" ? proof : ""}Summary: Ổn.\nVerdict: clear\n`);
}

function createFakeClaude(seenRuns: SeenRun[], developers: ReadonlyMap<string, DeveloperWork>) {
  return (input: StartClaudeRunInput): ClaudeRunHandle => {
    let finish: (exit: ClaudeRunExit) => void = () => undefined;
    const finished = new Promise<ClaudeRunExit>((done) => {
      finish = done;
    });
    const worktree = input.cwd;
    const sessionId = `s-${basename(worktree)}`;
    let isStopped = false;
    const work = async (): Promise<void> => {
      const role = basename(worktree).split("-")[0] ?? "";
      const promptFile = input.args.includes("--append-system-prompt-file") ? input.args[input.args.indexOf("--append-system-prompt-file") + 1] : undefined;
      const text = `${input.prompt}\n${promptFile ? readFileSync(promptFile, "utf8") : ""}`;
      const title = /(?:agent-fleet task|pull request #\d+) "([^"]+)"/.exec(text)?.[1] ?? "";
      seenRuns.push({ role, title, files: textFilesIn(worktree), prompt: text });
      if (role === "plan") writePlan(text, basename(resolve(worktree, "..", "..", "..")));
      if (role === "review" || role === "pr") writeReport(role, text);
      if (role === "dev") await (developers.get(title) ?? ((path: string) => writeFileSync(join(path, fileNameOf(title)), `${title}\n`)))(worktree);
      if (isStopped) return;
      input.onEvent({ kind: "session-started", sessionId, cwd: worktree, model: "fake" });
      if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: the criteria" });
      input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId, numTurns: 1, totalCostUsd: 0, resultText: role === "dev" ? "Goal: met — it works" : "done" });
      finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
    };
    setTimeout(() => {
      work().catch((error: unknown) => {
        console.log("  fake agent failed:", error);
        finish({ outcome: "exited", exitCode: 1, stderrTail: String(error) });
      });
    }, 30);
    return {
      pid: 1,
      finished,
      stop: async () => {
        isStopped = true;
        finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" });
      },
    };
  };
}

function prepareRepository(directory: string, repoPath: string): FakeRepository {
  const repository = createFakeRepository(directory, repoPath);
  git(repository.origin, "config", "core.logAllRefUpdates", "always");
  git(repository.origin, "update-ref", `refs/heads/${OTHER_TARGET}`, "refs/heads/main");
  return repository;
}

export async function startChainFleet(work: string, tasksFrom: (shop: FakeRepository) => object[] = () => []): Promise<ChainFleet> {
  mkdirSync(work, { recursive: true });
  process.env.AGENT_FLEET_GH = FAKE_GH;
  const shop = prepareRepository(join(work, "shop-github"), join(work, "shop"));
  const web = prepareRepository(join(work, "web-github"), join(work, "web"));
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
  const settingsOf = (projectId: string) => ({ projectId, linkPaths: [], setupCommands: [], gates: [], reviewRounds: 3, landing: "pr", targetBranch: "main", allowedTargetBranches: [OTHER_TARGET], mergeMethod: "squash", antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, requireProofFiles: false, codeReview: false } });
  const projects = [{ id: SHOP, name: "shop", repoPath: shop.repoPath }, { id: WEB, name: "web", repoPath: web.repoPath }];
  const statePath = join(work, "state.json");
  writeFileSync(statePath, JSON.stringify({ workspaces: [], projects, runs: [], agents, workflows, repositorySettings: [settingsOf(SHOP), settingsOf(WEB)], workerSettings: [MERGE_WORKER], tasks: tasksFrom(shop) }));
  const events = new Map<string, RunEvent[]>();
  const seenRuns: SeenRun[] = [];
  const developers = new Map<string, DeveloperWork>();
  let idCounter = 0;
  let isClosed = false;
  const orchestrator = await RunOrchestrator.create({
    store: new StateStore(statePath),
    runLog: {
      append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
      close: async () => undefined,
      read: async (runId: string) => events.get(runId) ?? [],
    },
    git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async () => "" },
    startRun: createFakeClaude(seenRuns, developers),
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
    maxConcurrentRuns: 8,
    notify: () => undefined,
    reportError: (message, error) => {
      if (isClosed) return;
      console.log("  reportError:", message, error instanceof Error ? error.message.slice(0, 300) : error);
    },
    now: () => new Date(),
    createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
    pullRequests: { source: ghPullRequestSource, intervalMinutes: 60, dataDir: work },
    writeFixTask: async (context) => ({ canFix: true, blocker: null, title: `Fix #${context.number}`, description: "Fix it.", goal: null }),
  });
  return { orchestrator, shop, web, statePath, seenRuns, developers, ignoreLaterErrors: () => void (isClosed = true) };
}

export async function closeChainFleet({ orchestrator, ignoreLaterErrors }: ChainFleet): Promise<void> {
  await orchestrator.stopAgentsForShutdown();
  await finishQueuedWork(orchestrator);
  ignoreLaterErrors();
}

export function addTask({ orchestrator }: ChainFleet, input: TaskInput): Promise<Task> {
  return orchestrator.createTask({
    homeProjectId: input.homeProjectId ?? SHOP,
    title: input.title,
    description: `Do ${input.title}.`,
    goal: input.goal ? { condition: input.goal, rounds: 3 } : null,
    mode: { kind: "workflow", workflowId: input.workflowId ?? "quick" },
    priority: "P2",
    risk: "low",
    dependsOn: input.dependsOn ?? [],
    waitForMerge: input.waitForMerge ?? false,
    targetBranch: input.targetBranch ?? null,
    parentId: input.parentId ?? null,
    integrationBranch: input.integrationBranch ?? null,
    hold: false,
  });
}

export function taskOf({ orchestrator }: ChainFleet, id: string): Task {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`Task ${id} is gone`);
  return task;
}

async function finishQueuedWork(orchestrator: RunOrchestrator): Promise<void> {
  for (let pumping: unknown = null; pumping !== Reflect.get(orchestrator, "pumping"); ) {
    pumping = Reflect.get(orchestrator, "pumping");
    await pumping;
  }
}

async function runScheduler(orchestrator: RunOrchestrator): Promise<void> {
  orchestrator.pumpTasks();
  await finishQueuedWork(orchestrator);
}

export async function waitUntil(fleet: ChainFleet, what: string, isTrue: () => boolean): Promise<void> {
  const deadline = Date.now() + STEP_DEADLINE_MS;
  while (Date.now() < deadline) {
    await runScheduler(fleet.orchestrator);
    if (isTrue()) return;
    await sleep(100);
  }
  const tasks = fleet.orchestrator.listTasks().map((task) => `${task.title}: ${task.stage} ${task.failureReason ?? task.readinessNote ?? ""} wait=${JSON.stringify(task.dependencyWait)} landings=${JSON.stringify(task.landings.map((landing) => [landing.state, landing.pullRequest?.isDraft]))}`);
  throw new Error(`Timed out waiting for ${what}\n${tasks.join("\n")}`);
}

export const untilDone = (fleet: ChainFleet, id: string) => waitUntil(fleet, `"${taskOf(fleet, id).title}" to open its pull request`, () => taskOf(fleet, id).stage === "done" && taskOf(fleet, id).landings.length > 0);

export async function letItSettle(fleet: ChainFleet, rounds = 12): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await runScheduler(fleet.orchestrator);
    await sleep(200);
  }
}

export async function runReviewWorker(fleet: ChainFleet): Promise<void> {
  await fleet.orchestrator.reviewPullRequestsNow(undefined);
  await waitUntil(fleet, "the pull request reviews to end", () => fleet.orchestrator.listPullRequestReviews().every((review) => review.reviewRunId === null));
  await fleet.orchestrator.reviewPullRequestsNow(undefined);
}

export function pullRequestOf(fleet: ChainFleet, taskId: string, repository = fleet.shop): LedgerPullRequest {
  const { landings, title } = taskOf(fleet, taskId);
  const entry = readLedger(repository).find((candidate) => landings.some((landing) => landing.prUrl?.endsWith(`/pr/${candidate.number}`)));
  if (!entry) throw new Error(`"${title}" has no pull request`);
  return entry;
}

export function ciPasses(fleet: ChainFleet, taskId: string): void {
  changePullRequest(fleet.shop, pullRequestOf(fleet, taskId).number, { checks: PASSING_CI });
}

export function gh(repository: FakeRepository, ...args: string[]): string {
  return execFileSync(process.execPath, [FAKE_GH, ...args], { cwd: repository.repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function branchCommit(repository: FakeRepository, branch: string): string {
  return git(repository.origin, "rev-parse", `refs/heads/${branch}`);
}

export function squashMergeAsPerson(repository: FakeRepository, entry: LedgerPullRequest): void {
  gh(repository, "pr", "merge", String(entry.number), "--squash", "--match-head-commit", branchCommit(repository, entry.head));
}

export function filesShownIn(repository: FakeRepository, number: number): string[] {
  const listed = JSON.parse(gh(repository, "pr", "list", "--json", "number,files")) as Array<{ number: number; files: Array<{ path: string }> }>;
  return listed.find((entry) => entry.number === number)?.files.map((file) => file.path) ?? [];
}

export function contentOn(repository: FakeRepository, branch: string, file: string): string {
  return git(repository.origin, "show", `refs/heads/${branch}:${file}`);
}

export function filesOn(repository: FakeRepository, branch: string): string[] {
  return git(repository.origin, "ls-tree", "--name-only", `refs/heads/${branch}`).split("\n").filter((name) => name.endsWith(".txt"));
}

export function pushAsPerson(repository: FakeRepository, branch: string, files: Record<string, string>, message: string): string {
  const seed = join(repository.directory, "seed");
  git(seed, "fetch", "-q", "origin");
  git(seed, "switch", "-q", "--detach", `origin/${branch}`);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(seed, name), content);
  git(seed, "add", "-A");
  git(seed, ...AS_PERSON, "commit", "-q", "-m", message);
  git(seed, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  const commit = git(seed, "rev-parse", "HEAD");
  git(seed, "switch", "-q", "main");
  return commit;
}

export function forcedUpdatesOf(repository: FakeRepository, branch: string): { updates: number; forced: number } {
  const lines = readFileSync(join(repository.origin, "logs", "refs", "heads", ...branch.split("/")), "utf8").split("\n").filter(Boolean);
  const isFastForward = (from: string, to: string) => {
    if (/^0+$/.test(from)) return true;
    try {
      git(repository.origin, "merge-base", "--is-ancestor", from, to);
      return true;
    } catch {
      return false;
    }
  };
  const forced = lines.filter((line) => {
    const [from = "", to = ""] = line.split(" ");
    return !isFastForward(from, to);
  });
  return { updates: lines.length, forced: forced.length };
}

interface McpAnswer {
  result?: { tools?: McpTool[]; content?: Array<{ text: string }>; isError?: boolean };
  error?: { message: string };
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: { properties: Record<string, { description?: string }> };
}

export interface McpClient {
  tools(): Promise<McpTool[]>;
  call(name: string, args: object): Promise<string>;
}

export async function withMcpServer<Result>(fleet: ChainFleet, use: (client: McpClient) => Promise<Result>): Promise<Result> {
  const pipe = `\\\\.\\pipe\\agent-fleet-dependency-chain-${process.pid}`;
  const ipc = await startIpcServer(pipe, createRequestHandlers(fleet.orchestrator, () => undefined), (message, error) => console.log("  ipc:", message, error));
  const server = spawn(process.execPath, [MCP_MAIN], { env: { ...process.env, AGENT_FLEET_PIPE: pipe }, stdio: ["pipe", "pipe", "inherit"] });
  const answers = new Map<number, (message: McpAnswer) => void>();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as McpAnswer & { id: number };
    answers.get(message.id)?.(message);
  });
  let nextId = 0;
  const request = (method: string, params: object) =>
    new Promise<McpAnswer>((done) => {
      const id = ++nextId;
      answers.set(id, done);
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
    return await use({
      tools: async () => (await request("tools/list", {})).result?.tools ?? [],
      call: async (name, args) => {
        const { result, error } = await request("tools/call", { name, arguments: args });
        const text = result?.content?.map((part) => part.text).join("\n") ?? "";
        if (error || result?.isError) throw new Error(`${name}: ${error?.message ?? text}`);
        return text;
      },
    });
  } finally {
    server.kill();
    await ipc.close();
  }
}
