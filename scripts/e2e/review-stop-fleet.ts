import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { PullRequestReview, RunEvent, Task } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import type { SquashMerge } from "../../packages/daemon/src/pr-reviewer.ts";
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
import { CART_FILE, commitFiles, SHOP, TEST_COMMAND, waitFor, workerSettingsOf } from "./fix-task-ready-fleet.ts";
import { createFakeRepository, git, urlOf, type FakeRepository } from "./setup-gate-samples.ts";

const CART = "export const total = (items) => items.length;\n";
export const OLD_TEST_FILE = "test/cart.test.mjs";
export const oldTestFileOf = (number: number) => `test/old-${number}.test.mjs`;
export const CART_TEST = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.mjs";\n\ntest("counts the items", () => assert.equal(total([1, 2]), 2));\n';
const SUPERVISOR_PROOF_PATTERN = /^Proof (\d+): `<command>` \| none {3}\(for: (.*)\)$/gm;
const CRITERION_COMMAND_PATTERN = /Proof:\s*[^`]*`([^`]+)`/;
const FIXED_PULL_REQUEST_PATTERN = /https:\/\/fake\.invalid\/pr\/(\d+)/;
const UNFINISHED = new Set(["on-hold", "backlog", "checking", "developing"]);

export interface ReviewPrompt {
  number: number;
  prompt: string;
}

export interface ReviewScript {
  // What the fake review agent writes for each pull request at its next review.
  reports: Map<number, string>;
  // What happens on GitHub while the agent reviews that pull request.
  duringReview: Map<number, () => void>;
  // The review of that pull request ends only once this is settled.
  reviewEndsAfter: Map<number, Promise<void>>;
  // What happens between asking GitHub for the merge of that pull request and its answer.
  duringMerge: Map<string, () => Promise<void>>;
  // What the developer of the fix task of that pull request does; without it that developer never ends.
  developers: Map<number, (worktreePath: string) => void>;
  prompts: ReviewPrompt[];
  merges: Array<{ url: string; followUpsBefore: number }>;
  // Merging one of these never answers, as when the daemon dies in the middle of it.
  neverMerged: Set<string>;
}

export interface ReviewFleet {
  orchestrator: RunOrchestrator;
  shop: FakeRepository;
  work: string;
  script: ReviewScript;
}

export function createShop(work: string, changeOldTest: readonly number[] = []): FakeRepository {
  const shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  commitFiles(shop, "main", { [CART_FILE]: CART, [OLD_TEST_FILE]: CART_TEST, ...Object.fromEntries(changeOldTest.map((number) => [oldTestFileOf(number), CART_TEST])) }, "add the cart");
  return shop;
}

export function writeStartState(work: string, shop: FakeRepository, tasks: readonly Task[]): void {
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  const agents = [
    { ...agent, id: "supervisor", name: "Supervisor", role: "supervise" },
    { ...agent, id: "dev", name: "Dev", role: "dev", projectIds: [SHOP] },
    { ...agent, id: "reviewer", name: "Reviewer", role: "review" },
  ];
  const workflows = [{ id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] }];
  const repositorySettings = [{ projectId: SHOP, linkPaths: [], setupCommands: [], gates: [TEST_COMMAND], reviewRounds: 20, landing: "pr-auto-merge", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: DEFAULT_ANTI_STUCK }];
  const workerSettings = [workerSettingsOf("pr-reviewer", false), { ...workerSettingsOf("task-rescuer", true), projectIds: [] }];
  writeFileSync(join(work, "state.json"), JSON.stringify({ workspaces: [], projects: [{ id: SHOP, name: "shop", repoPath: shop.repoPath }], runs: [], agents, workflows, repositorySettings, workerSettings, tasks }));
}

function readinessAnswerTo(prompt: string): string {
  const proofs = [...prompt.matchAll(SUPERVISOR_PROOF_PATTERN)].map(([, index = "", criterion = ""]) => {
    const command = CRITERION_COMMAND_PATTERN.exec(criterion)?.[1];
    return `Proof ${index}: ${command ? `\`${command}\`` : "none"}`;
  });
  return ["Risk: low", "Commit: fix(shop): repair the cart", "Issue: not-required", "Reasons: small fix", "Uncovered: none", "Spec: none", ...proofs].join("\n");
}

function fakeClaude(script: ReviewScript) {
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
    const act = async () => {
      if (role === "supervise") return complete(readinessAnswerTo(input.prompt));
      const develop = role === "dev" ? script.developers.get(Number(FIXED_PULL_REQUEST_PATTERN.exec(input.prompt)?.[1])) : undefined;
      if (develop) {
        develop(input.cwd);
        return complete("done");
      }
      if (role !== "pr") return;
      const number = Number(/pull request #(\d+) "/.exec(input.prompt)?.[1]);
      const reportPath = /Write your report to exactly (.+?\.md)\. Name file/.exec(input.prompt)?.[1];
      const report = script.reports.get(number);
      if (!reportPath || !report) throw new Error(`The fake review agent has no report for #${number}`);
      script.prompts.push({ number, prompt: input.prompt });
      script.duringReview.get(number)?.();
      script.duringReview.delete(number);
      await script.reviewEndsAfter.get(number);
      writeFileSync(reportPath, report);
      complete("done");
    };
    setTimeout(act, 30);
    return { pid: undefined, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
  };
}

export function newScript(): ReviewScript {
  return { reports: new Map(), duringReview: new Map(), reviewEndsAfter: new Map(), duringMerge: new Map(), developers: new Map(), prompts: [], merges: [], neverMerged: new Set() };
}

// Starts Agent Fleet on a data folder; called again on the same folder it is the daemon after a restart.
export async function openFleet(work: string, shop: FakeRepository, script: ReviewScript): Promise<ReviewFleet> {
  const events = new Map<string, RunEvent[]>();
  const squashMerge = async (repoPath: string, merge: SquashMerge) => {
    script.merges.push({ url: merge.url, followUpsBefore: orchestrator.listTasks().filter((task) => task.followsPullRequest === merge.url).length });
    if (script.neverMerged.has(merge.url)) return new Promise<void>(() => undefined);
    await script.duringMerge.get(merge.url)?.();
    return ghPullRequestSource.squashMerge(repoPath, merge);
  };
  const orchestrator: RunOrchestrator = await RunOrchestrator.create({
    store: new StateStore(join(work, "state.json")),
    runLog: {
      append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
      close: async () => undefined,
      read: async (runId: string) => events.get(runId) ?? [],
    },
    git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async () => "" },
    startRun: fakeClaude(script),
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
    maxConcurrentRuns: 30,
    endRunProcesses: async () => ({ isConfirmed: true, ended: [], remaining: [] }),
    notify: () => undefined,
    reportError: (message, error) => console.log("  reportError:", message, error instanceof Error ? error.message.slice(0, 300) : error),
    now: () => new Date(),
    createId: randomUUID,
    pullRequests: { source: { ...ghPullRequestSource, squashMerge }, intervalMinutes: 60, dataDir: work },
    rescueTask: async () => {
      throw new Error("No task of this check is rescued");
    },
  });
  return { orchestrator, shop, work, script };
}

export async function poll({ orchestrator }: ReviewFleet): Promise<void> {
  await orchestrator.reviewPullRequestsNow(undefined);
  await waitFor("the reviews to end", () => orchestrator.listPullRequestReviews().every((review) => review.reviewRunId === null));
  await orchestrator.reviewPullRequestsNow(undefined);
}

export function reviewOf({ orchestrator }: Pick<ReviewFleet, "orchestrator">, number: number): PullRequestReview {
  const review = orchestrator.listPullRequestReviews().find((candidate) => candidate.number === number);
  if (!review) throw new Error(`Agent Fleet does not know #${number}`);
  return review;
}

export function fixTasksOf({ orchestrator }: ReviewFleet, number: number): Task[] {
  return orchestrator.listTasks().filter((task) => task.fixesPullRequest?.url === urlOf(number));
}

export function followUpTasksOf({ orchestrator }: ReviewFleet, number: number): Task[] {
  return orchestrator.listTasks().filter((task) => task.followsPullRequest === urlOf(number));
}

// A person presses Merge on GitHub: Agent Fleet has no part in it.
export async function mergeAsPerson({ shop }: ReviewFleet, number: number): Promise<void> {
  const headSha = git(shop.origin, "rev-parse", `refs/heads/feat/pr-${number}`);
  await ghPullRequestSource.squashMerge(shop.repoPath, { url: urlOf(number), headSha, subject: `Merge #${number}` });
}

export async function stopFixTasks({ orchestrator }: ReviewFleet): Promise<void> {
  const unfinished = () => orchestrator.listTasks().filter((task) => task.fixesPullRequest && UNFINISHED.has(task.stage));
  const isAtWork = (task: Task) => orchestrator.listRuns().some((run) => run.taskId === task.id && run.role === "dev" && run.status === "running");
  await waitFor("the fix tasks to reach their developer", () => unfinished().every(isAtWork));
  await orchestrator.stopTasks(unfinished().map((task) => task.id));
  await waitFor("the fix tasks to stop", () => unfinished().length === 0);
}

export function commentOn({ directory }: FakeRepository, number: number): string {
  const path = join(directory, "fake-comments.json");
  const comments = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Array<{ pullRequest: number; body: string }>) : [];
  return comments.filter((comment) => comment.pullRequest === number).at(-1)?.body ?? "";
}
