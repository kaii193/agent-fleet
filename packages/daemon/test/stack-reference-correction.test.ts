import { rmSync } from "node:fs";
import type { TaskClosureReference } from "@agent-fleet/shared";
import { describeClosureReference } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOSED_AT, createRepository, createScenario, createStackMergedIntoRelease, createWorkFolder, git, LATER_URL, ON_TARGET_URL, RELEASE_BRANCH, SAME_REPOSITORY_URL, squashReleaseIntoMain, stackOf, stoppedLater } from "./fixtures/done-elsewhere.ts";

const SHORT_HASH_LENGTH = 8;
const CORRECTION_TEST_TIMEOUT_MS = 30_000;

let root: string;
let shop: string;

beforeEach(() => {
  root = createWorkFolder();
  shop = createRepository(root, "shop");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function createWronglyMarkedScenario() {
  const { earlierHead, mergedIntoRelease } = createStackMergedIntoRelease(shop);
  const squashed = squashReleaseIntoMain(shop);
  const scenario = await createScenario({
    root,
    shop,
    later: { ...stoppedLater(), stack: stackOf(CLOSED_AT, earlierHead) },
    mergeCommits: { [SAME_REPOSITORY_URL]: mergedIntoRelease, [ON_TARGET_URL]: squashed },
    bases: { [SAME_REPOSITORY_URL]: RELEASE_BRANCH, [ON_TARGET_URL]: "main" },
  });
  await scenario.orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", pullRequest: SAME_REPOSITORY_URL, closedBy: "app-user" });
  return { ...scenario, squashed };
}

const describeReference = (reference: TaskClosureReference | undefined) => (reference ? describeClosureReference(reference) : "nothing");

describe("correcting where an earlier task was done", () => {
  it.each(["commit", "pull request"])("lets the later task resume and move to the target branch after the reference is corrected to a %s", async (kind) => {
    const { orchestrator, earlierTask, laterTask, waitUntilIdle, setPullRequestBase, resumeLater, squashed } = await createWronglyMarkedScenario();
    const refusal = await resumeLater();
    const before = describeReference(earlierTask().closure?.reference);

    await orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", ...(kind === "commit" ? { commit: squashed.slice(0, SHORT_HASH_LENGTH) } : { pullRequest: ON_TARGET_URL }), closedBy: "mcp-user" });
    const stageBeforeResume = laterTask().stage;
    const answer = await resumeLater();
    await waitUntilIdle();

    const after = describeReference(earlierTask().closure?.reference);
    console.log(`Resume before the correction → ${refusal.split("\n")[0]}\nreference: ${before} → ${after}\n${answer}: ${stageBeforeResume} → ${laterTask().stage}\nbase of the pull request: ${JSON.stringify(setPullRequestBase.mock.calls)}`);
    expect(before).toBe(`pull request ${SAME_REPOSITORY_URL}`);
    expect(after).toBe(kind === "commit" ? `commit ${squashed}` : `pull request ${ON_TARGET_URL}`);
    expect(earlierTask()).toMatchObject({ stage: "not-needed", closure: { kind: "done-elsewhere", closedBy: "mcp-user" } });
    expect(stageBeforeResume).toBe("failed");
    expect(laterTask()).toMatchObject({ stage: "done", needsPerson: null, stack: null });
    expect(setPullRequestBase).toHaveBeenCalledWith(shop, LATER_URL, "main");
    expect(git(shop, "merge-base", squashed, "origin/later")).toBe(squashed);
    expect(git(shop, "diff", "--name-only", "origin/main", "origin/later")).toBe("later.txt");
  }, CORRECTION_TEST_TIMEOUT_MS);

  it("refuses the reference that is already saved, also as a shorter hash", async () => {
    const { orchestrator, earlierTask, squashed } = await createWronglyMarkedScenario();
    const mark = (reference: { commit?: string; pullRequest?: string }) => orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", ...reference, closedBy: "app-user" });

    await expect(mark({ pullRequest: SAME_REPOSITORY_URL })).rejects.toThrow("is not-needed; only a task");
    await mark({ commit: squashed });
    await expect(mark({ commit: squashed.slice(0, SHORT_HASH_LENGTH) })).rejects.toThrow("is not-needed; only a task");

    expect(earlierTask().closure?.reference).toEqual({ kind: "commit", commit: squashed });
  });

  it("keeps the saved reference when the new one is not on the target branch", async () => {
    const { orchestrator, earlierTask } = await createWronglyMarkedScenario();

    await expect(orchestrator.closeTaskDoneElsewhere({ taskId: "earlier", commit: git(shop, "rev-parse", RELEASE_BRANCH), closedBy: "app-user" })).rejects.toThrow("is not on the branch main");

    expect(earlierTask().closure?.reference).toEqual({ kind: "pull-request", url: SAME_REPOSITORY_URL });
  });

  it("does not let a person change what Agent Fleet closed itself", async () => {
    const { orchestrator, laterTask, squashed } = await createScenario({
      root,
      shop,
      later: { stage: "not-needed", stack: null, closure: { kind: "pull-request-merged", closedBy: "agent-fleet", reference: { kind: "pull-request", url: SAME_REPOSITORY_URL }, at: CLOSED_AT } },
      mergeCommits: {},
    }).then((scenario) => ({ ...scenario, squashed: git(shop, "rev-parse", "main") }));

    await expect(orchestrator.closeTaskDoneElsewhere({ taskId: "later", commit: squashed, closedBy: "app-user" })).rejects.toThrow("is not-needed; only a task");

    expect(laterTask().closure).toMatchObject({ kind: "pull-request-merged", closedBy: "agent-fleet" });
  });
});
