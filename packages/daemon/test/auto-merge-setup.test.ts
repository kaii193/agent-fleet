import { rmSync } from "node:fs";
import { openSetupTodos } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBoxesOf } from "../src/person-todo-body.ts";
import type { OpenPullRequest } from "../src/pr-reviewer.ts";
import { createBranch, createRepository, createScenario, createWorkFolder, EARLIER_URL, git, landingOf, LATER_URL, stackOf } from "./fixtures/done-elsewhere.ts";

const ITEM = "[before-merge] Mở cổng 8443";
const bodyOf = (box: "[ ]" | "[x]") => `## Cần người làm trước khi merge\n\n- ${box} ${ITEM}\n`;
const setupTodosOf = (body: string) => openSetupTodos(openBoxesOf(body), []);
const listed = (body: string): OpenPullRequest => ({ number: 2, title: "Thanh toán", url: LATER_URL, body, headRef: "later", headSha: "abc", baseRef: "earlier", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "pending", failingChecks: [], files: [] });

let root: string;
let shop: string;

beforeEach(() => {
  root = createWorkFolder();
  shop = createRepository(root, "shop");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("auto-merge of a pull request that moves to the target branch", () => {
  it.each([
    ["stays off while a box is still open", "[ ]", "[ ]", 0],
    ["is turned on once every box was ticked on GitHub", "[ ]", "[x]", 1],
    ["stays off when a box was opened on GitHub after the task saved an empty list", "[x]", "[ ]", 0],
  ] as const)("%s", async (_name, savedBox, boxOnGitHub, expectedCalls) => {
    const earlierHead = createBranch(shop, "earlier");
    createBranch(shop, "later");
    const pullRequest = { setupTodos: setupTodosOf(bodyOf(savedBox)), isDraft: false, mergeable: "MERGEABLE" as const, checks: "passing" as const, failingChecks: [], checkedAt: "2026-12-24T00:00:00.000Z" };
    const mergeCommits: Record<string, string> = {};
    const scenario = await createScenario({
      root,
      shop,
      later: { stage: "done", reviewVerdict: "clear", criteria: ["Khách trả tiền được"], stack: stackOf(null, earlierHead), landings: [{ ...landingOf("later", LATER_URL, "open"), note: `Waits for ${EARLIER_URL} to merge first`, pullRequest }] },
      mergeCommits,
      states: { [EARLIER_URL]: "OPEN" },
      settings: { landing: "pr-auto-merge" },
      watched: async () => [listed(bodyOf(boxOnGitHub))],
    });
    const setupTodos = () => scenario.laterTask().landings[0]?.pullRequest?.setupTodos;
    await scenario.waitUntilIdle();
    await scenario.orchestrator.reviewPullRequestsNow(undefined);
    expect(scenario.enableAutoMerge).not.toHaveBeenCalled();

    git(shop, "push", "-q", "origin", `${earlierHead}:refs/heads/main`);
    mergeCommits[EARLIER_URL] = earlierHead;
    scenario.known[EARLIER_URL] = "MERGED";
    await scenario.runSchedulerTick();

    console.log(`saved list: ${JSON.stringify(pullRequest.setupTodos)}\nlist after the worker read GitHub: ${JSON.stringify(setupTodos())}\nauto-merge turned on: ${scenario.enableAutoMerge.mock.calls.length} time(s); note: ${scenario.laterTask().landings[0]?.note}`);
    expect(scenario.laterTask().stack).toBeNull();
    expect(scenario.setPullRequestBase).toHaveBeenCalledWith(shop, LATER_URL, "main");
    expect(setupTodos()).toEqual(setupTodosOf(bodyOf(boxOnGitHub)));
    expect(scenario.enableAutoMerge).toHaveBeenCalledTimes(expectedCalls);
  });
});
