import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSetupLanding, SETUP_ITEMS, SETUP_URL } from "./fixtures/setup-landing.ts";

const TWO_LEFT = "Waiting for a person to confirm 2 setup item(s)";
const ONE_LEFT = "Waiting for a person to confirm 1 setup item(s)";
const NONE_LEFT = "Waiting for a person to merge";
const [FIRST = "", SECOND = ""] = SETUP_ITEMS;

type SetupLanding = Awaited<ReturnType<typeof createSetupLanding>>;

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-setup-note-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the note of a pull request that waits for setup", () => {
  it("counts the items still open after each confirmation, and stops asking once none is left", async () => {
    const { orchestrator, landing } = await createSetupLanding(root, { note: TWO_LEFT });
    const notes = [landing().note];

    await orchestrator.confirmPullRequestSetup(SETUP_URL, [FIRST]);
    notes.push(landing().note);
    await orchestrator.confirmPullRequestSetup(SETUP_URL, [SECOND]);
    notes.push(landing().note);

    console.log(notes.map((note, confirmed) => `${confirmed} confirmed → ${note}`).join("\n"));
    expect(notes).toEqual([TWO_LEFT, ONE_LEFT, NONE_LEFT]);
    expect(landing().pullRequest?.setupTodos).toEqual([]);
  });

  it("follows boxes ticked on GitHub at the next scheduler tick", async () => {
    const { landing, runSchedulerTick, tickOnGitHub } = await createSetupLanding(root, { note: TWO_LEFT });
    const notes = [landing().note];

    for (const item of SETUP_ITEMS) {
      tickOnGitHub([item]);
      await runSchedulerTick();
      notes.push(landing().note);
    }

    console.log(notes.map((note, ticked) => `${ticked} ticked on GitHub → ${note}`).join("\n"));
    expect(notes).toEqual([TWO_LEFT, ONE_LEFT, NONE_LEFT]);
  });

  it.each([
    ["in the app", async ({ orchestrator }: SetupLanding) => void (await orchestrator.confirmPullRequestSetup(SETUP_URL, SETUP_ITEMS))],
    ["on GitHub", async ({ tickOnGitHub, runSchedulerTick }: SetupLanding) => {
      tickOnGitHub(SETUP_ITEMS);
      await runSchedulerTick();
    }],
  ])("asks for setup again when a box is unticked on GitHub after all were confirmed %s", async (_where, confirmAll) => {
    const scenario = await createSetupLanding(root, { note: TWO_LEFT });
    const { landing, runSchedulerTick, tickOnGitHub, untickOnGitHub } = scenario;
    const notes = [landing().note];

    await confirmAll(scenario);
    notes.push(landing().note);
    untickOnGitHub(FIRST);
    await runSchedulerTick();
    notes.push(landing().note);
    expect(landing().pullRequest?.setupTodos).toEqual([FIRST]);
    untickOnGitHub(SECOND);
    await runSchedulerTick();
    notes.push(landing().note);
    tickOnGitHub(SETUP_ITEMS);
    await runSchedulerTick();
    notes.push(landing().note);

    console.log(["start", "all confirmed", "one unticked", "both unticked", "all ticked again"].map((step, index) => `${step} → ${notes[index]}`).join("\n"));
    expect(notes).toEqual([TWO_LEFT, NONE_LEFT, ONE_LEFT, TWO_LEFT, NONE_LEFT]);
  });

  it("keeps the newer count when a confirmation lands while GitHub is still being read", async () => {
    const { orchestrator, landing, runSchedulerTick, holdReading, pullRequestFacts } = await createSetupLanding(root, { note: TWO_LEFT });
    const finishReading = holdReading();
    const ticking = runSchedulerTick();
    await vi.waitFor(() => expect(pullRequestFacts).toHaveBeenCalled());

    await orchestrator.confirmPullRequestSetup(SETUP_URL, [FIRST]);
    finishReading();
    await ticking;

    expect(landing().pullRequest?.setupTodos).toEqual([SECOND]);
    expect(landing().note).toBe(ONE_LEFT);
  });
});
