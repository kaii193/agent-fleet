import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRepository, createScenario, createStackMergedIntoRelease, createWorkFolder, describeStop, EARLIER_URL, RELEASE_BRANCH, SAME_REPOSITORY_URL, squashReleaseIntoMain, stackOf, stoppedLater, CLOSED_AT } from "./fixtures/done-elsewhere.ts";

let root: string;
let shop: string;

beforeEach(() => {
  root = createWorkFolder();
  shop = createRepository(root, "shop");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function createClosedScenario() {
  const { earlierHead, mergedIntoRelease } = createStackMergedIntoRelease(shop);
  const scenario = await createScenario({
    root,
    shop,
    later: { ...stoppedLater(), stack: stackOf(CLOSED_AT, earlierHead) },
    mergeCommits: { [SAME_REPOSITORY_URL]: mergedIntoRelease },
    bases: { [SAME_REPOSITORY_URL]: RELEASE_BRANCH },
  });
  await scenario.orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });
  return scenario;
}

describe("a later task whose earlier pull request was closed and whose work is on another branch", () => {
  it.each(["Resume", "Pass → Done"])("refuses %s and names the branch, also after that branch was squash-merged into the target", async (action) => {
    const { orchestrator, laterTask, runSchedulerTick, setPullRequestBase, resumeLater } = await createClosedScenario();
    const act = action === "Resume" ? resumeLater : () => orchestrator.passTask("later").then(() => "Pass was accepted", (error: Error) => error.message);

    for (const moment of ["before the squash merge", "after the squash merge"]) {
      if (moment.startsWith("after")) squashReleaseIntoMain(shop);
      const refusal = await act();
      await runSchedulerTick();

      console.log(`${moment}\n${action} → ${refusal}\n${describeStop(laterTask())}`);
      expect(refusal).toContain(`merge vào nhánh "${RELEASE_BRANCH}"`);
      expect(refusal).toContain('nhánh đích "main"');
      expect(refusal).toContain(EARLIER_URL);
      expect(refusal).toContain(SAME_REPOSITORY_URL);
      expect(laterTask()).toMatchObject({ stage: "failed", needsPerson: refusal, failureReason: refusal, isStoppedByPerson: true, stack: { closedAt: CLOSED_AT } });
    }
    expect(setPullRequestBase).not.toHaveBeenCalled();
  });
});
