import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task, TaskLanding } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemLandingGit, type PullRequestState } from "../src/task-landing.ts";
import { createFleetIn, createStateWithTasks, settle } from "./fixtures/fleet.ts";

const EARLIER_URL = "https://example.invalid/shop/pull/1";
const LATER_URL = "https://example.invalid/shop/pull/2";
const SAME_REPOSITORY_URL = "https://example.invalid/Shop/pull/9";
const OTHER_REPOSITORY_URL = "https://example.invalid/billing/pull/7";
const CLOSED_AT = "2026-12-23T00:00:00.000Z";
const OLD_REASON = "The earlier pull request was closed";
const WORKFLOW_LENGTH = 2;

let root: string;
let shop: string;
let mergedInBilling: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function commitFile(repo: string, name: string): string {
  writeFileSync(join(repo, name), `${name}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `add ${name}`);
  return git(repo, "rev-parse", "HEAD");
}

function createRepository(name: string): string {
  const repo = join(root, name);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, `${name}.git`)]);
  execFileSync("git", ["clone", "-q", join(root, `${name}.git`), repo], { stdio: "ignore" });
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "checkout", "-q", "-b", "main");
  commitFile(repo, `${name}.txt`);
  git(repo, "push", "-q", "origin", "main");
  return repo;
}

function createBranch(repo: string, name: string): string {
  git(repo, "checkout", "-q", "-b", name);
  const head = commitFile(repo, `${name}.txt`);
  git(repo, "push", "-q", "origin", name);
  return head;
}

const landingOf = (branch: string, prUrl: string, state: TaskLanding["state"]): TaskLanding => ({ projectId: "p1", branch, prUrl, autoMerge: false, state, note: null });

interface Scenario {
  later: Partial<Task>;
  mergeCommits: Record<string, string>;
  states?: Record<string, PullRequestState>;
}

async function createScenario({ later, mergeCommits, states = {} }: Scenario) {
  const known: Record<string, PullRequestState> = { [EARLIER_URL]: "CLOSED", [LATER_URL]: "OPEN", [OTHER_REPOSITORY_URL]: "MERGED", [SAME_REPOSITORY_URL]: "MERGED", ...states };
  const seeded = await createStateWithTasks(join(root, "tasks"), [
    { id: "earlier", title: "Thêm giỏ hàng", stage: "failed", landings: [landingOf("earlier", EARLIER_URL, "closed")] },
    { id: "later", title: "Thanh toán", dependsOn: ["earlier"], stepIndex: WORKFLOW_LENGTH, landings: [landingOf("later", LATER_URL, "open")], ...later },
  ]);
  const state = { ...seeded, projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })) };
  const setPullRequestBase = vi.fn(async () => undefined);
  const { orchestrator } = await createFleetIn(join(root, "tasks"), {
    store: { load: async () => state, save: async () => undefined },
    landingGit: {
      ...systemLandingGit,
      pullRequestState: async (_repoPath, url) => known[url] ?? "OPEN",
      mergeCommitOf: async (_repoPath, url) => mergeCommits[url] ?? null,
      setPullRequestBase,
      pullRequestFacts: async () => ({ setupTodos: [], isDraft: false, mergeable: "UNKNOWN", checks: "none", failingChecks: [] }),
    },
  });
  const laterTask = () => {
    const task = orchestrator.listTasks().find((candidate) => candidate.id === "later");
    if (!task) throw new Error("The later task is gone");
    return task;
  };
  const runSchedulerTick = async () => {
    orchestrator.pumpTasks();
    await vi.waitFor(() => expect(orchestrator.getUpdateReadiness().isIdle).toBe(true));
    await settle();
  };
  return { orchestrator, known, laterTask, runSchedulerTick, setPullRequestBase };
}

const stackOf = (closedAt: string | null, head: string | null = null): Task["stack"] => ({ taskId: "earlier", prUrl: EARLIER_URL, branch: "earlier", head, closedAt });
const stoppedLater = (): Partial<Task> => ({ stage: "failed", needsPerson: OLD_REASON, failureReason: OLD_REASON, isStoppedByPerson: true, stack: stackOf(CLOSED_AT) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-elsewhere-"));
  shop = createRepository("shop");
  mergedInBilling = git(createRepository("billing"), "rev-parse", "HEAD");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("a later task whose earlier task was done by a pull request of another repository", () => {
  it.each([
    ["its own pull request waits to be merged", WORKFLOW_LENGTH],
    ["it stopped in the middle of its steps", 1],
  ])("refuses Resume, says which pull request, and keeps it with the person when %s", async (_when, stepIndex) => {
    const { orchestrator, laterTask, runSchedulerTick } = await createScenario({ later: { ...stoppedLater(), stepIndex }, mergeCommits: { [OTHER_REPOSITORY_URL]: mergedInBilling } });
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: OTHER_REPOSITORY_URL, closedBy: "app-user" });

    const refusal = await orchestrator.startTasks(["later"]).then(() => "Resume was accepted", (error: Error) => error.message);

    console.log(`Resume → ${refusal}\nstage: ${laterTask().stage}`);
    expect(refusal).toContain(OTHER_REPOSITORY_URL);
    expect(refusal).toContain(EARLIER_URL);
    await runSchedulerTick();
    expect(laterTask()).toMatchObject({ stage: "failed", needsPerson: refusal, failureReason: refusal, isStoppedByPerson: true, stack: { closedAt: CLOSED_AT } });
  });

  it("moves a task that already went back to done to the person at the next scheduler tick", async () => {
    const { orchestrator, known, laterTask, runSchedulerTick } = await createScenario({ later: { stage: "done", stack: stackOf(null) }, mergeCommits: { [OTHER_REPOSITORY_URL]: mergedInBilling }, states: { [EARLIER_URL]: "OPEN" } });
    orchestrator.holdNewWork(true);
    known[EARLIER_URL] = "CLOSED";
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: OTHER_REPOSITORY_URL, closedBy: "app-user" });
    const before = laterTask();

    orchestrator.holdNewWork(false);
    await runSchedulerTick();

    console.log(`before the tick: ${before.stage}, needsPerson: ${before.needsPerson}\nafter the tick: ${laterTask().stage}, needsPerson: ${laterTask().needsPerson}`);
    expect(before.stage).toBe("done");
    expect(laterTask()).toMatchObject({ stage: "failed", needsPerson: expect.stringContaining(OTHER_REPOSITORY_URL), stack: { closedAt: expect.any(String) } });
  });

  it("lets it follow the earlier pull request again once that one is reopened", async () => {
    const { orchestrator, laterTask } = await createScenario({ later: stoppedLater(), mergeCommits: { [OTHER_REPOSITORY_URL]: mergedInBilling }, states: { [EARLIER_URL]: "OPEN" } });
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: OTHER_REPOSITORY_URL, closedBy: "app-user" });

    await orchestrator.startTasks(["later"]);

    expect(laterTask()).toMatchObject({ stage: "done", needsPerson: null, stack: { prUrl: EARLIER_URL, closedAt: null } });
  });
});

describe("a later task whose earlier task was done by a pull request of the same repository", () => {
  it("waits until that work is on the target branch, then moves its pull request there", async () => {
    const merged = createBranch(shop, "earlier");
    createBranch(shop, "later");
    const { orchestrator, laterTask, runSchedulerTick, setPullRequestBase } = await createScenario({ later: { ...stoppedLater(), stack: stackOf(CLOSED_AT, merged) }, mergeCommits: { [SAME_REPOSITORY_URL]: merged } });
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });

    await orchestrator.startTasks(["later"]);
    await runSchedulerTick();
    expect(laterTask()).toMatchObject({ stage: "done", stack: { prUrl: EARLIER_URL, closedAt: null } });
    expect(setPullRequestBase).not.toHaveBeenCalled();

    git(shop, "push", "-q", "origin", `${merged}:refs/heads/main`);
    await runSchedulerTick();
    expect(laterTask()).toMatchObject({ stage: "done", stack: null });
    expect(setPullRequestBase).toHaveBeenCalledWith(shop, LATER_URL, "main");
  });

  it.each([
    [["[before-merge] Mở cổng 8443"], "Waiting for a person to confirm 1 setup item(s)"],
    [[], "Waiting for a person to merge"],
  ])("says what its pull request waits for once it is on the target branch, with open setup %j", async (setupTodos, expectedNote) => {
    const merged = createBranch(shop, "earlier");
    createBranch(shop, "later");
    git(shop, "push", "-q", "origin", `${merged}:refs/heads/main`);
    const landing: TaskLanding = { ...landingOf("later", LATER_URL, "open"), note: `Waits for ${EARLIER_URL} to merge first`, pullRequest: { setupTodos, isDraft: false, mergeable: "MERGEABLE", checks: "passing", failingChecks: [], checkedAt: "2026-12-24T00:00:00.000Z" } };
    const { orchestrator, laterTask, runSchedulerTick } = await createScenario({ later: { ...stoppedLater(), stack: stackOf(CLOSED_AT, merged), landings: [landing] }, mergeCommits: { [SAME_REPOSITORY_URL]: merged } });
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });

    await orchestrator.startTasks(["later"]);
    await runSchedulerTick();

    console.log(`open setup: ${setupTodos.length}, after the move → ${laterTask().landings[0]?.note}`);
    expect(laterTask()).toMatchObject({ stack: null, landings: [{ note: expectedNote, pullRequest: { setupTodos } }] });
  });
});
