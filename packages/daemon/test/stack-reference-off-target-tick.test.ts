import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PullRequestState } from "../src/task-landing.ts";
import { createRepository, createScenario, createStackMergedIntoRelease, createWorkFolder, describeStop, EARLIER_URL, RELEASE_BRANCH, SAME_REPOSITORY_URL, squashReleaseIntoMain, stackOf } from "./fixtures/done-elsewhere.ts";

let root: string;
let shop: string;

beforeEach(() => {
  root = createWorkFolder();
  shop = createRepository(root, "shop");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function createDoneScenario(earlierState: PullRequestState, baseError?: Error) {
  const { earlierHead, mergedIntoRelease } = createStackMergedIntoRelease(shop);
  const scenario = await createScenario({
    root,
    shop,
    later: { stage: "done", stack: stackOf(null, earlierHead) },
    mergeCommits: { [SAME_REPOSITORY_URL]: mergedIntoRelease, [EARLIER_URL]: mergedIntoRelease },
    bases: { [SAME_REPOSITORY_URL]: RELEASE_BRANCH, [EARLIER_URL]: RELEASE_BRANCH },
    states: { [EARLIER_URL]: "OPEN" },
    ...(baseError ? { baseError } : {}),
  });
  scenario.orchestrator.holdNewWork(true);
  scenario.known[EARLIER_URL] = earlierState;
  return scenario;
}

describe("a done task that waits for work that is on another branch", () => {
  it.each([
    ["the earlier pull request was closed", "CLOSED", SAME_REPOSITORY_URL, false],
    ["the earlier pull request was closed and the branch was squash-merged", "CLOSED", SAME_REPOSITORY_URL, true],
    ["the earlier pull request itself was merged into that branch", "MERGED", EARLIER_URL, false],
  ] as const)("goes to the person at the next scheduler tick when %s", async (_when, earlierState, pullRequest, isSquashed) => {
    const { orchestrator, laterTask, runSchedulerTick } = await createDoneScenario(earlierState);
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest, closedBy: "app-user" });
    if (isSquashed) squashReleaseIntoMain(shop);
    const before = laterTask();

    orchestrator.holdNewWork(false);
    await runSchedulerTick();

    const after = laterTask();
    console.log(`before the tick → ${describeStop(before)}\nafter the tick → ${describeStop(after)}`);
    expect(before).toMatchObject({ stage: "done", needsPerson: null });
    expect(after).toMatchObject({ stage: "failed", isStoppedByPerson: true, stack: { closedAt: expect.any(String) } });
    expect(after.needsPerson).toContain(`merge vào nhánh "${RELEASE_BRANCH}"`);
    expect(after.needsPerson).toContain('nhánh đích "main"');
  });

  it("keeps waiting while the earlier pull request is still open", async () => {
    const { orchestrator, laterTask, runSchedulerTick } = await createDoneScenario("OPEN");
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });

    orchestrator.holdNewWork(false);
    await runSchedulerTick();

    expect(laterTask()).toMatchObject({ stage: "done", needsPerson: null, stack: { closedAt: null } });
  });

  it("still names the target branch when GitHub does not say where the work was merged", async () => {
    const { orchestrator, laterTask, runSchedulerTick } = await createDoneScenario("CLOSED", new Error("gh: connection reset"));
    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });

    orchestrator.holdNewWork(false);
    await runSchedulerTick();

    expect(laterTask()).toMatchObject({ stage: "failed", needsPerson: expect.stringContaining('nhánh đích "main"') });
  });
});
