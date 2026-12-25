import { rmSync } from "node:fs";
import type { TaskLanding } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOSED_AT, createBranch, createRepository, createScenario as createScenarioIn, createWorkFolder, EARLIER_URL, git, landingOf, LATER_URL, OTHER_REPOSITORY_URL, RELEASE_BRANCH, SAME_REPOSITORY_URL, stackOf, stoppedLater, WORKFLOW_LENGTH, type Scenario } from "./fixtures/done-elsewhere.ts";

let root: string;
let shop: string;
let mergedInBilling: string;

const createScenario = (scenario: Omit<Scenario, "root" | "shop">) => createScenarioIn({ root, shop, ...scenario });

beforeEach(() => {
  root = createWorkFolder();
  shop = createRepository(root, "shop");
  mergedInBilling = git(createRepository(root, "billing"), "rev-parse", "HEAD");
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
  it("refuses Resume until that work is on the target branch, then moves its pull request there", async () => {
    const merged = createBranch(shop, "earlier");
    createBranch(shop, "later");
    const { orchestrator, laterTask, runSchedulerTick, setPullRequestBase, resumeLater } = await createScenario({ later: { ...stoppedLater(), stack: stackOf(CLOSED_AT, merged) }, mergeCommits: { [SAME_REPOSITORY_URL]: merged }, bases: { [SAME_REPOSITORY_URL]: RELEASE_BRANCH } });
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });

    expect(await resumeLater()).toContain(RELEASE_BRANCH);
    await runSchedulerTick();
    expect(laterTask()).toMatchObject({ stage: "failed", needsPerson: expect.stringContaining(RELEASE_BRANCH), stack: { prUrl: EARLIER_URL, closedAt: CLOSED_AT } });
    expect(setPullRequestBase).not.toHaveBeenCalled();

    git(shop, "push", "-q", "origin", `${merged}:refs/heads/main`);
    await orchestrator.startTasks(["later"]);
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
