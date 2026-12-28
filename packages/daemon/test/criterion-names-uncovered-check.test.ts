import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving, gatesAskedAlongside, leavesNamedCheckUncovered } from "../src/fleet-run-criteria.ts";
import { createSuiteGate, openPlannedTask, PRICE_CRITERION, PRICE_SECTION, report, resultsIn, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
const LINT_FAILURE = "lint: 3 errors";

const criterionOf = (outcome: string, proof: string[]) => `${outcome} — Proof: ${proof.map((command) => `\`${command}\``).join(", ")}`;

function expectLeftToDeveloper(outcome: string, proof: string[], gates: string[]): void {
  const criterion = criterionOf(outcome, proof);
  const found = { judged: gateCommandsProving(criterion, gates), alongside: gatesAskedAlongside(criterion, gates) };
  console.log(`${criterion} | gates: ${gates.join(", ")} → ${JSON.stringify(found)}`);
  expect(found).toEqual({ judged: [], alongside: proof });
}

describe("a criterion that names a check its proof does not run", () => {
  it.each([
    ["Lint is clean", ["pnpm test"]],
    ["No regressions, typecheck and lint pass", ["pnpm test"]],
    ["Toàn bộ bộ test vẫn pass", ["pnpm lint"]],
    ["The repository's checks still pass", ["pnpm test"]],
  ])("is left to the developer and QC, as the review asked: %s", (outcome, proof) => expectLeftToDeveloper(outcome, proof, GATES));

  it.each([
    ["`pnpm lint` still passes", ["pnpm test"]],
    ["Lint passes with no failing tests", ["pnpm lint"]],
    ["Tests and every other check pass", ["pnpm test"]],
    ["The lint check and the other gates pass", ["pnpm lint"]],
    ["Mọi lệnh kiểm vẫn pass và toàn bộ bộ test vẫn pass", ["pnpm test"]],
    ["typecheck, lint and tests still pass", ["pnpm typecheck", "pnpm test"]],
  ])("is left to them in other words too: %s", (outcome, proof) => expectLeftToDeveloper(outcome, proof, GATES));

  it("is left to them when the proof runs one of two test gates", () => {
    expectLeftToDeveloper("All tests pass", ["pnpm test"], [...GATES, "pnpm test:e2e"]);
  });

  it.each([
    ["Lint is clean", ["pnpm test"], ["pnpm test"]],
    ["typecheck, lint and tests still pass", ["pnpm lint", "pnpm test"], ["pnpm lint", "pnpm test"]],
    ["Lint is clean", ["make check"], ["make check"]],
  ])("is left to them when no gate is the check it names: %s", (outcome, proof, gates) => expectLeftToDeveloper(outcome, proof, gates));
});

describe("a task over several repositories", () => {
  it.each([
    ["The repository's checks still pass", ["pnpm test"], ["pnpm test"], false],
    ["The repository's checks still pass", ["pnpm test"], ["pnpm lint", "pnpm test"], true],
    ["The repository's checks still pass", ["pnpm test"], ["pnpm lint"], true],
    ["Lint is clean", ["pnpm lint"], ["pnpm test"], false],
    ["Nothing else breaks", ["pnpm test"], ["pnpm lint"], false],
  ])("%s, proven by %j: a repository with the gates %j leaves a named check uncovered: %s", (outcome, proof, gates, expected) => {
    expect(leavesNamedCheckUncovered(criterionOf(outcome, proof), gates)).toBe(expected);
  });
});

describe("in a fleet run", () => {
  let work = "";
  let gate = "";

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "agent-fleet-uncovered-"));
    ({ gate } = createSuiteGate(work));
  });

  afterEach(() => removeFolder(work));

  it("keeps QC's \"Chưa đạt\" when lint already fails at the base commit and only the suite is the proof", async () => {
    const script = join(work, "lint.mjs");
    writeFileSync(script, `console.log(${JSON.stringify(LINT_FAILURE)});\nprocess.exit(1);\n`);
    const fleet = await openPlannedTask(work, gate, { suiteOutcome: "lint and tests still pass", extraGates: [`node "${script.replaceAll("\\", "/")}"`] });
    await fleet.endDeveloper(1, "Goal: met");
    const { prompt } = (await fleet.agent(2)).input;
    expect(prompt.slice(prompt.indexOf("The criteria:"))).toContain(`2. ${fleet.suiteCriterion}`);

    await fleet.endQc(2, report(`${PRICE_SECTION}\n\n### 2. ${fleet.suiteCriterion}\n\n**Kết quả:** Chưa đạt\n\n**Bằng chứng:** ${LINT_FAILURE}`));
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    // The next agent is running, or the task has ended: either way the round has been judged.
    await vi.waitFor(() => expect(fleet.started.length > 3 || ["done", "failed"].includes(fleet.task().stage)).toBe(true), WAIT);
    const [round] = fleet.task().ledger;
    const results = resultsIn(fleet.directory);
    console.log(`LINT FAILS AT BASE: gates passed=${fleet.task().verification?.passed}, stage=${fleet.task().stage}\nreport=${JSON.stringify(results)}\nmet=${JSON.stringify(round?.met)}\nnotMet=${JSON.stringify(round?.notMet)}`);
    expect(fleet.task().verification?.passed).toBe(true);
    expect(results).toContainEqual([fleet.suiteCriterion, "not-met"]);
    expect(round).toMatchObject({ met: [PRICE_CRITERION], notMet: [fleet.suiteCriterion] });
    expect(fleet.task().stage).not.toBe("done");
  }, TEST_TIMEOUT_MS);

  it.each([
    ["leaves the criterion to the developer when another repository has a check the proof does not run", ["pnpm lint"], false],
    ["still judges it when the other repository has no gate", [], true],
  ])("%s", async (_case, otherGates, isJudged) => {
    const fleet = await openPlannedTask(work, gate, { suiteOutcome: "The repository's checks still pass", otherGates });
    const { prompt } = (await fleet.agent(1)).input;
    console.log(`OTHER REPOSITORY'S GATES ${JSON.stringify(otherGates)}: judged by Agent Fleet=${prompt.includes("except criterion 2")}`);
    expect(prompt.includes("except criterion 2")).toBe(isJudged);
  }, TEST_TIMEOUT_MS);
});
