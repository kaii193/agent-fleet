import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DEFAULT_ANTI_STUCK, handoverGapOf, type DaemonNotification, type PullRequestReview, type RunEvent, type Task, type WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasNoTests, passedWithoutTests, runCheck } from "../src/check-compare.ts";
import { fixTaskStandingOf } from "../src/fix-task-standing.ts";
import type { FixTaskContext, WrittenFixTask } from "../src/fix-task-writer.ts";
import type { OpenPullRequest, PullRequestSource } from "../src/pr-reviewer.ts";
import type { ClaudeRunExit, StartClaudeRunInput } from "../src/run-executor.ts";
import type { DaemonState } from "../src/state-store.ts";
import { systemLandingGit } from "../src/task-landing.ts";
import { deleteRunWorktree } from "../src/worktree-cleanup.ts";
import { prepareRunWorktree, runWorktreePath } from "../src/worktree-prep.ts";
import { createBranch, createRepository, git } from "./fixtures/done-elsewhere.ts";
import { createFleetIn, createStateWithTasks } from "./fixtures/fleet.ts";

const URL = "https://fake.invalid/pr/1";
const WAIT = { timeout: 30_000 };
// Real git and real commands take seconds each on a busy machine. The limit is above WAIT, so a wait that fails names what it waited for.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const PR_WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const RESCUER: WorkerSettings = { ...PR_WORKER, id: "task-rescuer", projectIds: [] };
const VITEST = resolve(import.meta.dirname, "../../../node_modules/vitest/vitest.mjs").replaceAll("\\", "/");
const vitestOn = (file: string) => `node "${VITEST}" run --passWithNoTests --globals ${file}`;
const PASSES_ALREADY = "đã pass trên nhánh của pull request";
const PLANNED_PROOF_PATTERN = /^Proof (\d+): `<command>` \| none {3}\(for: .*?Proof: `([^`]+)`.*\)$/gm;

const textWith = (title: string, proof: string | null): WrittenFixTask => ({ canFix: true, blocker: null, title, description: `Repair the cart.\n\nDone when:\n- the total is right${proof ? ` — Proof: \`${proof}\` passes` : ""}`, goal: null });
const NO_PROOF = (title: string) => textWith(title, null);
const PROVES_NOTHING = (title: string) => textWith(title, `node -e "process.exit(0)"`);
const READY = (title: string) => textWith(title, "node --test test/fixed.test.mjs");
const CANNOT_RUN = (title: string) => textWith(title, `node -e "require('not-installed-here')"`);

let work: string;
let shop: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-rewrite-"));
  shop = createRepository(work, "shop");
  mkdirSync(join(shop, "test"));
  writeFileSync(join(shop, "test", "old.test.mjs"), 'it("holds", () => expect(1).toBe(1));\n');
  git(shop, "add", "-A");
  git(shop, "commit", "-q", "-m", "add a test");
  git(shop, "push", "-q", "origin", "main");
});
// Windows keeps the folder of a process that just ended locked for a moment.
afterEach(() => vi.waitFor(() => rmSync(work, { recursive: true, force: true }), { timeout: 10_000, interval: 200 }));

function supervisorAnswerTo(prompt: string): string {
  const proofs = [...prompt.matchAll(PLANNED_PROOF_PATTERN)].map(([, index, command]) => `Proof ${index}: \`${command}\``);
  return ["Risk: low", "Commit: fix(shop): repair the cart", "Issue: not-required", "Reasons: small", "Uncovered: none", "Spec: none", ...proofs].join("\n");
}

// The supervisor of the intake answers once `mayAnswer` settles; a developer keeps working until it is stopped.
const fakeClaude = (mayAnswer: Promise<void>) => (input: StartClaudeRunInput) => {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  if (basename(input.cwd).startsWith("supervise")) {
    const answer = () => {
      input.onEvent({ kind: "session-started", sessionId: "s", cwd: input.cwd, model: "fake" });
      input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: "s", numTurns: 1, totalCostUsd: 0, resultText: supervisorAnswerTo(input.prompt) });
      finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
    };
    void mayAnswer.then(() => setTimeout(answer, 5));
  }
  return { pid: undefined, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "" }) };
};

async function seededState(): Promise<DaemonState> {
  const seeded = await createStateWithTasks(join(work, "tasks"), [{}]);
  const supervisor = { id: "supervisor", name: "Supervisor", role: "supervise" as const, model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  return {
    ...seeded,
    tasks: [],
    runs: [],
    agents: [...seeded.agents, supervisor],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] }],
    projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })),
    repositorySettings: seeded.repositorySettings.map((settings) => ({ ...settings, landing: "pr-auto-merge" as const, antiStuck: DEFAULT_ANTI_STUCK })),
  };
}

interface GitHub {
  pullRequest: OpenPullRequest;
}

const failingPullRequest = (): GitHub => ({ pullRequest: { number: 1, title: "Thêm giỏ hàng", url: URL, body: "", headRef: "cart", headSha: createBranch(shop, "cart"), baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: ["src/cart.mjs"] } });

async function openFleet(texts: ReadonlyArray<(title: string) => WrittenFixTask>, { state, github = failingPullRequest(), stateOnGitHub = () => "OPEN", mayAnswer = Promise.resolve() }: { state?: DaemonState; github?: GitHub; stateOnGitHub?: () => "OPEN" | "MERGED"; mayAnswer?: Promise<void> } = {}) {
  const loaded = state ?? (await seededState());
  const events = new Map<string, RunEvent[]>();
  const saved: DaemonState[] = [];
  const notified: DaemonNotification[] = [];
  const writes: FixTaskContext[] = [];
  const source: PullRequestSource = {
    listMine: async () => [{ ...github.pullRequest }],
    failureLog: async () => "test failed",
    squashMerge: async () => undefined,
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const { orchestrator } = await createFleetIn(join(work, "tasks"), {
    store: { load: async () => loaded, save: async (next) => void saved.push(structuredClone(next)) },
    runLog: { append: (runId, event) => void events.set(runId, [...(events.get(runId) ?? []), event]), close: async () => undefined, read: async (runId) => events.get(runId) ?? [] },
    startRun: fakeClaude(mayAnswer),
    prepareWorktree: prepareRunWorktree,
    deleteWorktree: deleteRunWorktree,
    landingGit: { ...systemLandingGit, mergeCommitOf: async () => null, pullRequestState: async () => stateOnGitHub(), pullRequestBase: async () => "main", pullRequestFacts: async () => ({ setupTodos: [], isDraft: false, mergeable: "UNKNOWN", checks: "failing", failingChecks: ["test"] }) },
    pullRequests: { source, intervalMinutes: 0, dataDir: work },
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(work, "sweeps") },
    maxConcurrentRuns: 4,
    notify: (notification) => void notified.push(notification),
    now: () => new Date(),
    createId: () => `${Math.random().toString(16).slice(2, 10)}-0000`,
    writeFixTask: async (context) => {
      writes.push(context);
      const write = texts[writes.length - 1];
      if (!write) throw new Error("The writer is asked too often");
      return write(`Fix attempt ${writes.length}`);
    },
    rescueTask: async () => Promise.reject(new Error("No rescue is expected")),
  });
  if (!state) for (const settings of [RESCUER, PR_WORKER]) await orchestrator.saveWorkerSettings(settings);
  const review = (): PullRequestReview | undefined => orchestrator.listPullRequestReviews()[0];
  const fixTasks = (): Task[] => orchestrator.listTasks().filter((task) => task.fixesPullRequest?.url === URL);
  const isIntakeOver = ({ stage, devRunIds }: Task) => stage === "failed" || stage === "rejected" || devRunIds.length > 0;
  const intakeEnds = async () => {
    await vi.waitFor(() => expect(fixTasks().every(isIntakeOver)).toBe(true), WAIT);
    await vi.waitFor(() => expect(fixTasks().every((task) => task.stage !== "failed" || review()?.pendingFix === "rewrite" || ["needs-human", "skipped"].includes(review()?.decision ?? ""))).toBe(true), WAIT);
  };
  const poll = async () => {
    await orchestrator.reviewPullRequestsNow(undefined);
    await intakeEnds();
  };
  return { orchestrator, github, writes, review, fixTasks, intakeEnds, poll, saved };
}

describe("a fix task that intake refused", () => {
  it("is written again on the same task with the reasons, and then reaches the developer", async () => {
    const { fixTasks, poll, review, writes } = await openFleet([PROVES_NOTHING, READY]);
    await poll();
    const [refused] = fixTasks();
    expect(refused).toMatchObject({ stage: "failed", stopKind: "not-ready" });
    expect(review()).toMatchObject({ decision: "blocked", pendingFix: "rewrite" });

    await poll();

    expect(writes).toHaveLength(2);
    expect(writes[1]?.previous).toMatchObject({ description: expect.stringContaining("process.exit(0)"), gaps: [expect.stringContaining(PASSES_ALREADY)] });
    expect(fixTasks()).toMatchObject([{ id: refused?.id, title: "Fix attempt 2", stage: "developing", stopKind: null }]);
    expect(review()).toMatchObject({ decision: "blocked", pendingFix: null, fixRewrites: { count: 1 } });
  });

  it("is written at most two more times; then the task is closed and only the pull request waits for a person", async () => {
    const { fixTasks, orchestrator, poll, review, writes } = await openFleet([PROVES_NOTHING, PROVES_NOTHING, PROVES_NOTHING]);
    for (let check = 0; check < 6; check++) await poll();

    expect(writes).toHaveLength(3);
    expect(fixTasks()).toMatchObject([{ stage: "rejected", needsPerson: null }]);
    expect(orchestrator.listTasks().filter((task) => task.stage === "failed" || task.needsPerson)).toEqual([]);
    expect(review()).toMatchObject({ decision: "needs-human", pendingFix: null, fixRewrites: { count: 2 } });
    expect(review()?.reasons[0]).toContain("đã viết task sửa 3 lần mà vẫn chưa giao được cho agent");
    expect(review()?.reasons[0]).toContain("lệnh đã pass sẵn");
  });

  it("shares its two rewrites with the texts refused before a task was made", async () => {
    const { fixTasks, poll, review, writes } = await openFleet([NO_PROOF, PROVES_NOTHING, NO_PROOF]);
    for (let check = 0; check < 4; check++) await poll();

    expect(writes).toHaveLength(3);
    expect(writes[1]?.previous?.gaps.join()).toContain("the total is right");
    expect(writes[2]?.previous?.gaps.join()).toContain(PASSES_ALREADY);
    expect(fixTasks()).toMatchObject([{ stage: "rejected" }]);
    expect(review()).toMatchObject({ decision: "needs-human", fixRewrites: { count: 2 } });
  });

  it("gets no more rewrites after a restart than before it", async () => {
    const first = await openFleet([PROVES_NOTHING, PROVES_NOTHING]);
    await first.poll();
    await first.poll();
    const state = first.saved.at(-1);
    if (!state) throw new Error("Nothing was saved");

    const again = await openFleet([PROVES_NOTHING], { state, github: first.github });
    for (let check = 0; check < 3; check++) await again.poll();

    expect(first.writes).toHaveLength(2);
    expect(again.writes).toHaveLength(1);
    expect(again.review()).toMatchObject({ decision: "needs-human", fixRewrites: { count: 2 } });
  });

  it("counts again from zero for a new commit, and closes the refused task of the old one", async () => {
    const { fixTasks, github, poll, review, writes } = await openFleet([PROVES_NOTHING, PROVES_NOTHING, READY]);
    await poll();
    await poll();
    git(shop, "checkout", "-q", "cart");
    writeFileSync(join(shop, "more.txt"), "more\n");
    git(shop, "add", "-A");
    git(shop, "commit", "-q", "-m", "more");
    git(shop, "push", "-q", "origin", "cart");
    github.pullRequest = { ...github.pullRequest, headSha: git(shop, "rev-parse", "HEAD") };
    await poll();

    expect(writes).toHaveLength(3);
    expect(writes[2]?.previous).toBeUndefined();
    expect(fixTasks().map((task) => task.stage)).toEqual(["rejected", "developing"]);
    expect(review()).toMatchObject({ decision: "blocked", isFixTaskRunning: true });
  });

  // The base moves on to the same file the pull request adds, so merging it leaves a real conflict.
  const conflictWithBase = (github: GitHub) => {
    git(shop, "checkout", "-q", "main");
    writeFileSync(join(shop, "cart.txt"), "the cart of main\n");
    git(shop, "add", "-A");
    git(shop, "commit", "-q", "-m", "another cart");
    git(shop, "push", "-q", "origin", "main");
    github.pullRequest = { ...github.pullRequest, mergeable: "CONFLICTING", checks: "none", failingChecks: [] };
  };
  const developerFileOf = (orchestrator: Awaited<ReturnType<typeof openFleet>>["orchestrator"], task: Task | undefined, name: string) => {
    const run = orchestrator.listRuns().find(({ id }) => id === task?.devRunIds[0]);
    if (!run) throw new Error("No developer run started");
    return readFileSync(join(runWorktreePath(shop, run.worktreeName), name), "utf8");
  };

  it("gets the base branch in its worktree when the pull request conflicts by the time it is written again", async () => {
    const { fixTasks, github, orchestrator, poll, review, writes } = await openFleet([PROVES_NOTHING, READY]);
    await poll();
    const [refused] = fixTasks();
    expect(refused).toMatchObject({ stage: "failed", fixesPullRequest: { mergeBase: null } });
    conflictWithBase(github);

    await poll();

    expect(writes.map(({ problem }) => problem)).toEqual(["failing-ci", "conflict"]);
    expect(fixTasks()).toMatchObject([{ id: refused?.id, stage: "developing", fixesPullRequest: { url: URL, branch: "cart", mergeBase: "main" } }]);
    await vi.waitFor(() => expect(developerFileOf(orchestrator, fixTasks()[0], "cart.txt")).toMatch(/<<<<<<<[\s\S]*the cart of main[\s\S]*>>>>>>>/), WAIT);
    expect(review()).toMatchObject({ decision: "blocked", isFixTaskRunning: true });
  });

  it("no longer gets the base branch when the conflict is gone and CI fails by the time it is written again", async () => {
    const { fixTasks, github, poll, writes } = await openFleet([PROVES_NOTHING, PROVES_NOTHING, READY]);
    await poll();
    conflictWithBase(github);
    await poll();
    expect(fixTasks()).toMatchObject([{ stage: "failed", fixesPullRequest: { mergeBase: "main" } }]);
    github.pullRequest = { ...github.pullRequest, mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"] };

    await poll();

    expect(writes.map(({ problem }) => problem)).toEqual(["failing-ci", "conflict", "failing-ci"]);
    expect(fixTasks()).toMatchObject([{ stage: "developing", fixesPullRequest: { mergeBase: null } }]);
  });

  it("is closed by the sweep when its pull request is merged while it waits to be written again", async () => {
    let prState: "OPEN" | "MERGED" = "OPEN";
    const { fixTasks, orchestrator, poll } = await openFleet([PROVES_NOTHING], { stateOnGitHub: () => prState });
    await poll();
    expect(fixTasks()).toMatchObject([{ stage: "failed", stopKind: "not-ready" }]);
    prState = "MERGED";

    await orchestrator.runSweep();

    expect(fixTasks()).toMatchObject([{ stage: "not-needed", needsPerson: null, closure: { kind: "pull-request-merged" } }]);
  });

  it("is not written again when a command cannot run in this environment", async () => {
    const { fixTasks, poll, review, writes } = await openFleet([CANNOT_RUN]);
    await poll();
    await poll();

    expect(writes).toHaveLength(1);
    expect(fixTasks()).toMatchObject([{ stage: "failed", stopKind: "not-ready" }]);
    expect(review()).toMatchObject({ decision: "needs-human", pendingFix: null });
  });

  it("is not written again for a missing setting, or once a person stopped it", () => {
    const refusalOf = (code: "rescuer-off" | "no-developer" | "no-proof", isStoppedByPerson = false) => {
      const task = { stage: "failed", stopKind: "not-ready", isStoppedByPerson, needsPerson: "Why", steps: [], handoverGaps: [handoverGapOf({ code, detail: "Why", items: [] })] } as unknown as Task;
      return fixTaskStandingOf({ taskId: "t1", task, rescuerActs: true }).refusal;
    };

    expect(refusalOf("no-proof")).toEqual(["Why"]);
    expect(refusalOf("rescuer-off")).toBeUndefined();
    expect(refusalOf("no-developer")).toBeUndefined();
    expect(refusalOf("no-proof", true)).toBeUndefined();
  });
});

describe("a refused fix task while the worker does not act on its pull request", () => {
  const WORKER_OFF: WorkerSettings = { ...PR_WORKER, isEnabled: false };

  it("is written again, not closed as repaired, when a person checks now with the worker off", async () => {
    const { fixTasks, orchestrator, poll, review, writes } = await openFleet([PROVES_NOTHING, READY]);
    await poll();
    const [refused] = fixTasks();
    await orchestrator.saveWorkerSettings(WORKER_OFF);

    await poll();

    expect(writes).toHaveLength(2);
    expect(fixTasks()).toMatchObject([{ id: refused?.id, stage: "developing", failureReason: null }]);
    expect(review()).toMatchObject({ pendingFix: null, fixRewrites: { count: 1 } });
  });

  it("is promised no rewrite when the worker is turned off during its intake, until it is on again", async () => {
    let answer: () => void = () => undefined;
    const mayAnswer = new Promise<void>((done) => {
      answer = done;
    });
    const { fixTasks, intakeEnds, orchestrator, poll, review, writes } = await openFleet([PROVES_NOTHING, READY], { mayAnswer });
    await orchestrator.reviewPullRequestsNow(undefined);
    await vi.waitFor(() => expect(fixTasks()).toMatchObject([{ stage: "checking" }]), WAIT);
    await orchestrator.saveWorkerSettings(WORKER_OFF);
    answer();
    await intakeEnds();
    const [refused] = fixTasks();

    expect(refused).toMatchObject({ stage: "failed", stopKind: "not-ready" });
    expect(review()).toMatchObject({ decision: "needs-human", pendingFix: null });
    expect(writes).toHaveLength(1);

    await orchestrator.saveWorkerSettings(PR_WORKER);
    await vi.waitFor(() => expect(writes).toHaveLength(2), WAIT);
    await poll();
    expect(fixTasks()).toMatchObject([{ id: refused?.id, stage: "developing" }]);
  });

  it.each<[string, Partial<OpenPullRequest>]>([
    ["is a draft", { isDraft: true }],
    ["is labelled wip", { labels: ["wip"] }],
    ["is labelled do-not-merge", { labels: ["do-not-merge"] }],
  ])("is promised no rewrite while the pull request %s, and is written again once it is ready", async (_what, skipped) => {
    const { fixTasks, github, poll, review, writes } = await openFleet([PROVES_NOTHING, READY]);
    await poll();
    const [refused] = fixTasks();
    const ready = github.pullRequest;
    github.pullRequest = { ...ready, ...skipped };
    for (let check = 0; check < 4; check++) await poll();

    expect(review()).toMatchObject({ decision: "skipped", pendingFix: null });
    expect(writes).toHaveLength(1);
    expect(fixTasks()).toMatchObject([{ id: refused?.id, stage: "failed", stopKind: "not-ready" }]);

    github.pullRequest = ready;
    await poll();

    expect(writes).toHaveLength(2);
    expect(fixTasks()).toMatchObject([{ id: refused?.id, stage: "developing" }]);
  });
});

describe("a proof command run by the real vitest --passWithNoTests", () => {
  const checkWith = async (command: string) => {
    const { orchestrator } = await openFleet([]);
    return orchestrator.checkTask({ homeProjectId: "p1", title: "Task", description: `Do it.\n\nDone when:\n- It works — Proof: \`${command}\` passes`, goal: null, mode: { kind: "workflow", workflowId: "quick" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: "main", parentId: null, integrationBranch: null, acceptance: [command], proofs: [command] });
  };

  it("counts as not met when its test file does not exist yet", async () => {
    const command = vitestOn("test/new.test.mjs");
    const today = await runCheck(command, shop);
    expect(today).toMatchObject({ exitCode: 0, tail: expect.stringContaining("No test files found") });

    const { gaps, proofPlan, ready } = await checkWith(command);

    expect(proofPlan).toMatchObject([{ status: "unwritten", detail: expect.stringContaining("chưa có test/new.test.mjs") }]);
    expect(gaps).toEqual([]);
    expect(ready).toBe(true);
  });

  it("is still refused when it already passes", async () => {
    const { gaps, proofPlan, ready } = await checkWith(vitestOn("test/old.test.mjs"));

    expect(proofPlan).toMatchObject([{ status: "passes", detail: expect.stringContaining("đã pass trên nhánh đích") }]);
    expect(gaps).toEqual([expect.stringContaining("nên không chứng minh được thay đổi")]);
    expect(ready).toBe(false);
  });

  it("proves nothing at the final check either when it ran no test", async () => {
    const [empty, real] = await Promise.all([runCheck(vitestOn("test/new.test.mjs"), shop), runCheck(vitestOn("test/old.test.mjs"), shop)]);

    expect([hasNoTests(empty), passedWithoutTests(empty)]).toEqual([false, true]);
    expect([real.exitCode, passedWithoutTests(real)]).toEqual([0, false]);
  });
});
