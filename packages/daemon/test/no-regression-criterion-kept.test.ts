import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving, gatesAskedAlongside } from "../src/fleet-run-criteria.ts";
import { createSuiteGate, openPlannedTask, PRICE_CRITERION, PRICE_SECTION, report, resultsIn, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
const NO_REGRESSION = "Không làm hỏng: toàn bộ bộ test vẫn pass";

let work = "";
let suiteFails = "";
let gate = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-no-regression-"));
  ({ gate, suiteFails } = createSuiteGate(work));
});

afterEach(() => removeFolder(work));

const openNoRegressionTask = () => openPlannedTask(work, gate, { suiteOutcome: NO_REGRESSION });

describe("a criterion that only promises the whole suite still passes", () => {
  it("is not asked of the developer or QC, and is met when the gate passes", async () => {
    const fleet = await openNoRegressionTask();
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    const toProve = instructions.slice(instructions.indexOf("The acceptance criteria you must prove:"));
    expect(developer.input.prompt).toContain("except criterion 2");
    expect(instructions).toContain(`Agent Fleet runs and judges these acceptance criteria itself, after you finish:\n2. ${fleet.suiteCriterion}`);
    expect(toProve).toContain(`1. ${PRICE_CRITERION}`);
    expect(toProve).not.toContain(NO_REGRESSION);

    await fleet.endDeveloper(1, "Goal: met");
    const { prompt } = (await fleet.agent(2)).input;
    const forQc = prompt.slice(prompt.indexOf("The criteria:"));
    expect(prompt).toContain(`Agent Fleet judges these criteria itself, from its own run of the repository's gates`);
    expect(forQc).toContain(`1. ${PRICE_CRITERION}`);
    expect(forQc).not.toContain(NO_REGRESSION);

    await fleet.endQc(2, report(PRICE_SECTION));
    await vi.waitFor(() => expect(fleet.task().stage).toBe("done"), WAIT);
    console.log(`GATE PASSES: stage=${fleet.task().stage}, met=${JSON.stringify(fleet.task().ledger.at(-1)?.met)}`);
    expect(fleet.task().ledger.at(-1)).toMatchObject({ met: [PRICE_CRITERION, fleet.suiteCriterion], notMet: [] });
    expect(resultsIn(fleet.directory)).toContainEqual([fleet.suiteCriterion, "met"]);
  }, TEST_TIMEOUT_MS);

  it("is not met when the gate fails, and the work goes back to the developer without QC", async () => {
    const fleet = await openNoRegressionTask();
    await fleet.agent(1);
    writeFileSync(suiteFails, "");
    await fleet.endDeveloper(1, "Goal: met");
    await fleet.agent(2);
    console.log(`GATE FAILS: stage=${fleet.task().stage}, notMet=${JSON.stringify(fleet.task().ledger.at(-1)?.notMet)}, QC runs=${fleet.runs("review").length}`);
    expect(fleet.task().ledger.at(-1)).toMatchObject({ met: [], notMet: [fleet.suiteCriterion] });
    expect(fleet.task().stage).toBe("developing");
    expect(fleet.runs("dev")).toHaveLength(2);
    expect(fleet.runs("review")).toHaveLength(0);
  }, TEST_TIMEOUT_MS);
});

describe("the outcomes Agent Fleet judges from its gates", () => {
  it.each([
    NO_REGRESSION,
    "Nothing else breaks",
    "2. Nothing else breaks.",
    "must not break: the whole test suite still passes",
    "All tests pass",
    "existing tests still pass (must not break)",
    "`pnpm test` still passes",
    "No regressions",
    "Existing behaviour is unchanged",
    "Everything else still works as before",
    "Không có gì khác bị hỏng",
    "Không làm hỏng chức năng khác",
    "Các chức năng khác vẫn chạy như cũ",
    "Toàn bộ bộ test vẫn pass",
    "Không có gì khác bị hỏng và toàn bộ bộ test vẫn pass",
  ])("%s", (outcome) => {
    const criterion = `${outcome} — Proof: \`pnpm test\``;
    expect(gateCommandsProving(criterion, GATES)).toEqual(["pnpm test"]);
    expect(gatesAskedAlongside(criterion, GATES)).toEqual([]);
  });
});

describe("the outcomes that name checks the test gate does not run", () => {
  it.each([
    "typecheck, lint and tests still pass",
    "The repository's checks still pass",
    "Mọi lệnh kiểm chung của repository vẫn pass",
  ])("%s", (outcome) => {
    const criterion = `${outcome} — Proof: \`pnpm test\``;
    expect(gateCommandsProving(criterion, GATES)).toEqual([]);
    expect(gatesAskedAlongside(criterion, GATES)).toEqual(["pnpm test"]);
  });
});
