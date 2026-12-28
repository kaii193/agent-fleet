import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import type { RunEvent, Task, WorkerSettings } from "@agent-fleet/shared";
import type { FixTaskContext, WrittenFixTask } from "../../packages/daemon/src/fix-task-writer.ts";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { ghPullRequestSource } from "../../packages/daemon/src/pr-source.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/index.ts";
import { changePullRequest, createFakeRepository, git, openPullRequest, readLedger, urlOf, type FakeRepository, type LedgerPullRequest } from "./setup-gate-samples.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRendererImport = specifier.startsWith("./") && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/renderer/src/");
    return nextResolve(isRendererImport ? `${specifier}.ts` : specifier, context);
  },
});
const { groupKeyOf } = await import("../../packages/app/src/renderer/src/board-groups.ts");
const { collectPullRequestData } = await import("../../packages/app/src/renderer/src/board-pull-requests.ts");
const { pullRequestActionOf } = await import("../../packages/app/src/renderer/src/task-detail-model.ts");
const { statusLineOf } = await import("../../packages/app/src/renderer/src/task-status-line.ts");

export const SHOP = "p-shop";
export const TEST_COMMAND = "node --test";
export const CART_FILE = "src/cart.mjs";
export const LEGACY_FILE = "src/legacy.mjs";
export const ACCENTED_NOTES = "docs/ghi chú.txt";
export const ACCENTED_LEGACY = "tài liệu/bản cũ.txt";
export const CHECK_COMMAND = "node scripts/check.mjs";
const WAIT_MS = 90_000;
const AS_PERSON = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
const CHECK_SCRIPT = 'import { existsSync } from "node:fs";\nconst missing = process.argv.slice(2).filter((file) => !existsSync(file));\nconsole.log(missing.length > 0 ? `missing ${missing.join(" ")}` : "checked");\nprocess.exit(missing.length);\n';
const CART = "export const total = (items) => items.length;\n";
const CART_TEST = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.mjs";\n\ntest("counts the items", () => assert.equal(total([1, 2]), 2));\n';
export const ACCENTED_LEGACY_TEXT = Array.from({ length: 20 }, (_, index) => `dòng ${index + 1}\n`).join("");
const SUPERVISOR_PROOF_PATTERN = /^Proof (\d+): `<command>` \| none {3}\(for: (.*)\)$/gm;
const CRITERION_COMMAND_PATTERN = /Proof:\s*[^`]*`([^`]+)`/;

export interface Fleet {
  orchestrator: RunOrchestrator;
  shop: FakeRepository;
  writerCalls: FixTaskContext[];
}

export interface FleetScript {
  developerCommands: string[];
  reportOf: (title: string) => string;
  write: (context: FixTaskContext, attempt: number) => WrittenFixTask;
  rescuerIsOn?: boolean;
  tasks?: (shop: FakeRepository) => Task[];
}

export function commitFiles({ directory }: FakeRepository, branch: string, files: Record<string, string | null>, message: string): string {
  const seed = join(directory, "seed");
  git(seed, "switch", "-q", branch);
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      rmSync(join(seed, path));
      continue;
    }
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    writeFileSync(join(seed, path), content);
  }
  git(seed, "add", "-A");
  git(seed, ...AS_PERSON, "commit", "-q", "-m", message);
  git(seed, "push", "-q", "origin", branch);
  const sha = git(seed, "rev-parse", "HEAD");
  git(seed, "switch", "-q", "main");
  return sha;
}

export function openPullRequestWith(shop: FakeRepository, number: number, title: string, files: Record<string, string | null>, patch: Partial<LedgerPullRequest> = {}, body = "What changes."): string {
  openPullRequest(shop, number, title, body, patch);
  return commitFiles(shop, `feat/pr-${number}`, files, title);
}

function proofPlanFor(prompt: string): string {
  const lines = [...prompt.matchAll(SUPERVISOR_PROOF_PATTERN)].map(([, index = "", criterion = ""]) => {
    const command = CRITERION_COMMAND_PATTERN.exec(criterion)?.[1];
    return `Proof ${index}: ${command ? `\`${command}\`` : "none"}`;
  });
  return ["Risk: low", "Commit: fix(shop): repair the cart", "Issue: not-required", "Reasons: small fix", "Uncovered: none", "Spec: none", ...lines].join("\n");
}

function fakeClaude(reportOf: FleetScript["reportOf"]) {
  return (input: StartClaudeRunInput): ClaudeRunHandle => {
    let finish: (exit: ClaudeRunExit) => void = () => undefined;
    const finished = new Promise<ClaudeRunExit>((done) => {
      finish = done;
    });
    const name = basename(input.cwd);
    const role = name.split("-")[0];
    const complete = (resultText: string) => {
      input.onEvent({ kind: "session-started", sessionId: `s-${name}`, cwd: input.cwd, model: "fake" });
      input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s-${name}`, numTurns: 1, totalCostUsd: 0, resultText });
      finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
    };
    const act = () => {
      if (role === "supervise") return complete(proofPlanFor(input.prompt));
      if (role !== "pr") return;
      const title = /pull request #\d+ "([^"]+)"/.exec(input.prompt)?.[1] ?? "";
      const reportPath = /Write your report to exactly (.+?\.md)\./.exec(input.prompt)?.[1];
      if (reportPath) writeFileSync(reportPath, reportOf(title));
      complete("done");
    };
    setTimeout(act, 30);
    return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
  };
}

export async function startFleet(work: string, script: FleetScript): Promise<Fleet> {
  const shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  commitFiles(shop, "main", { [CART_FILE]: CART, "test/cart.test.mjs": CART_TEST, [LEGACY_FILE]: "export const legacy = 1;\n", "scripts/check.mjs": CHECK_SCRIPT, [ACCENTED_NOTES]: "notes\n", [ACCENTED_LEGACY]: ACCENTED_LEGACY_TEXT }, "add the cart");
  const statePath = join(work, "state.json");
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: script.developerCommands };
  const agents = [
    { ...agent, id: "supervisor", name: "Supervisor", role: "supervise" },
    { ...agent, id: "dev", name: "Dev", role: "dev", projectIds: [SHOP] },
    { ...agent, id: "reviewer", name: "Reviewer", role: "review" },
  ];
  const workflows = [{ id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] }];
  const repositorySettings = [{ projectId: SHOP, linkPaths: [], setupCommands: [], gates: [TEST_COMMAND], reviewRounds: 20, landing: "pr-auto-merge", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: DEFAULT_ANTI_STUCK }];
  const workerSettings = [workerSettingsOf("pr-reviewer", false), { ...workerSettingsOf("task-rescuer", script.rescuerIsOn ?? true), projectIds: [] }];
  writeFileSync(statePath, JSON.stringify({ workspaces: [], projects: [{ id: SHOP, name: "shop", repoPath: shop.repoPath }], runs: [], agents, workflows, repositorySettings, workerSettings, tasks: script.tasks?.(shop) ?? [] }));
  const events = new Map<string, RunEvent[]>();
  const writerCalls: FixTaskContext[] = [];
  let idCounter = 0;
  const orchestrator = await RunOrchestrator.create({
    store: new StateStore(statePath),
    runLog: {
      append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
      close: async () => undefined,
      read: async (runId: string) => events.get(runId) ?? [],
    },
    git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async () => "" },
    startRun: fakeClaude(script.reportOf),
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
    maxConcurrentRuns: 20,
    notify: () => undefined,
    reportError: (message, error) => console.log("  reportError:", message, error instanceof Error ? error.message.slice(0, 300) : error),
    now: () => new Date(),
    createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
    pullRequests: { source: ghPullRequestSource, intervalMinutes: 60, dataDir: work },
    writeFixTask: async (context) => {
      writerCalls.push(context);
      return script.write(context, writerCalls.filter((call) => call.number === context.number).length);
    },
    rescueTask: async () => {
      throw new Error("No task of this check is rescued");
    },
  });
  return { orchestrator, shop, writerCalls };
}

export function refuseMerges({ repoPath }: FakeRepository): () => void {
  const hook = join(repoPath, ".git", "hooks", "pre-merge-commit");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho 'merges are refused here' >&2\nexit 1\n", { mode: 0o755 });
  return () => rmSync(hook);
}

export function workerSettingsOf(id: string, isEnabled: boolean): WorkerSettings {
  return { id, isEnabled, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 12 };
}

export async function waitFor(what: string, isTrue: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (isTrue()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function poll({ orchestrator }: Fleet): Promise<void> {
  await orchestrator.reviewPullRequestsNow(undefined);
  await waitFor("the reviews to end", () => orchestrator.listPullRequestReviews().every((review) => review.reviewRunId === null));
  await orchestrator.reviewPullRequestsNow(undefined);
}

export function fixTasksOf({ orchestrator }: Fleet, number: number): Task[] {
  return orchestrator.listTasks().filter((task) => task.fixesPullRequest?.url === urlOf(number));
}

export async function settledFixTaskOf(fleet: Fleet, number: number): Promise<Task | undefined> {
  await waitFor(`the fix task of #${number} to pass or fail its intake`, () => fixTasksOf(fleet, number).every((task) => task.stage === "failed" || task.stage === "rejected" || task.devRunIds.length > 0));
  return fixTasksOf(fleet, number)[0];
}

export function cardOf({ orchestrator }: Fleet, task: Task): { group: string; text: string } {
  const tasks = orchestrator.listTasks();
  const worker = orchestrator.listWorkers().find((candidate) => candidate.id === "pr-reviewer") ?? null;
  const board = { tasksById: new Map(tasks.map((candidate) => [candidate.id, candidate])), now: new Date(), rescuerActs: true, pullRequests: collectPullRequestData(tasks, orchestrator.listPullRequestReviews(), worker) };
  const group = groupKeyOf(task, board);
  return { group, text: statusLineOf(task, { group, waitsFor: [], pullRequestAction: pullRequestActionOf(task, board) }) };
}

export function pullRequestStateOf(shop: FakeRepository, number: number): { state: string; autoMerge: boolean } {
  const entry = readLedger(shop).find((candidate) => candidate.number === number);
  return { state: entry?.state ?? "missing", autoMerge: entry?.autoMerge ?? false };
}

export { changePullRequest };
