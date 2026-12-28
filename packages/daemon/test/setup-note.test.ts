import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WAIT } from "./fixtures/fleet.ts";
import { createSetupLanding, SETUP_ITEMS, SETUP_URL } from "./fixtures/setup-landing.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const TWO_LEFT = "Waiting for a person to confirm 2 setup item(s)";
const ONE_LEFT = "Waiting for a person to confirm 1 setup item(s)";
const NONE_LEFT = "Waiting for a person to merge";
const [FIRST = "", SECOND = ""] = SETUP_ITEMS;

type SetupLanding = Awaited<ReturnType<typeof createSetupLanding>>;

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-fleet-setup-note-"));
});

afterEach(() => removeFolder(root));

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
    await vi.waitFor(() => expect(pullRequestFacts).toHaveBeenCalled(), WAIT);

    await orchestrator.confirmPullRequestSetup(SETUP_URL, [FIRST]);
    finishReading();
    await ticking;

    expect(landing().pullRequest?.setupTodos).toEqual([SECOND]);
    expect(landing().note).toBe(ONE_LEFT);
  });
});

describe("the note of a pull request that the PR Reviewer Worker watches", () => {
  it.each([
    ["every box was ticked", SETUP_ITEMS, NONE_LEFT, []],
    ["one of two boxes was ticked", [FIRST], ONE_LEFT, [SECOND]],
  ])("follows GitHub at the next check of the Worker when %s", async (_when, ticked, expectedNote, expectedTodos) => {
    const { orchestrator, landing, tickOnGitHub, pullRequestFacts } = await createSetupLanding(root, { note: TWO_LEFT, isWorkerOn: true });
    await orchestrator.reviewPullRequestsNow(undefined);
    const before = landing();

    tickOnGitHub(ticked);
    await orchestrator.reviewPullRequestsNow(undefined);

    const describeLanding = ({ note, pullRequest }: typeof before) => `${note} | setupTodos: ${JSON.stringify(pullRequest?.setupTodos)}`;
    console.log(`${ticked.length} of ${SETUP_ITEMS.length} ticked on GitHub\nbefore the Worker read it → ${describeLanding(before)}\nafter → ${describeLanding(landing())}`);
    expect(before).toMatchObject({ note: TWO_LEFT, pullRequest: { setupTodos: SETUP_ITEMS } });
    expect(landing()).toMatchObject({ note: expectedNote, pullRequest: { setupTodos: expectedTodos } });
    expect(pullRequestFacts).not.toHaveBeenCalled();
  });

  it("leaves the task alone when the Worker reads nothing new", async () => {
    const { orchestrator, landing } = await createSetupLanding(root, { note: TWO_LEFT, isWorkerOn: true });
    await orchestrator.reviewPullRequestsNow(undefined);
    const before = landing();

    await orchestrator.reviewPullRequestsNow(undefined);

    expect(landing()).toBe(before);
  });

  it("keeps a confirmation made while the Worker is still reading GitHub", async () => {
    const { orchestrator, landing, holdReading, listMine } = await createSetupLanding(root, { note: TWO_LEFT, isWorkerOn: true });
    await orchestrator.reviewPullRequestsNow(undefined);
    listMine.mockClear();
    const finishReading = holdReading();
    const checking = orchestrator.reviewPullRequestsNow(undefined);
    await vi.waitFor(() => expect(listMine).toHaveBeenCalled(), WAIT);

    await orchestrator.confirmPullRequestSetup(SETUP_URL, [FIRST]);
    finishReading();
    await checking;

    expect(landing()).toMatchObject({ note: ONE_LEFT, pullRequest: { setupTodos: [SECOND] } });
  });
});
