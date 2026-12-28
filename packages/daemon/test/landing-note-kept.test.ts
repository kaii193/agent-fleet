import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSetupLanding, SETUP_ITEMS, SETUP_URL } from "./fixtures/setup-landing.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-note-kept-"));
});

afterEach(() => removeFolder(root));

describe("a landing note that is not about setup", () => {
  it.each<[string | null, boolean]>([
    ["Waits for https://example.invalid/shop/pull/1 to merge first", false],
    ["Merges by itself once CI passes", true],
    ["High risk, or its completion criteria are not proven: waiting for a person to merge", false],
    ["Auto-merge could not be turned on: Waiting for a person to confirm 2 setup item(s)", false],
    [null, false],
  ])("stays as it is when the pull request is updated: %s", async (note, autoMerge) => {
    const { orchestrator, landing, runSchedulerTick, tickOnGitHub } = await createSetupLanding(root, { note, autoMerge });

    await orchestrator.confirmPullRequestSetup(SETUP_URL, SETUP_ITEMS.slice(0, 1));
    const afterConfirming = landing().note;
    tickOnGitHub(SETUP_ITEMS);
    await runSchedulerTick();

    console.log(`before: ${note}\nafter confirming: ${afterConfirming}\nafter reading GitHub again: ${landing().note}`);
    expect(landing().pullRequest?.setupTodos).toEqual([]);
    expect([afterConfirming, landing().note]).toEqual([note, note]);
  });
});
