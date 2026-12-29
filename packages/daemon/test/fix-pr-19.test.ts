import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving, gatesAskedAlongside, hasTestGate, leavesNamedCheckUncovered } from "../src/fleet-run-criteria.ts";
import { createSuiteGate, openPlannedTask, PRICE_CRITERION, PRICE_SECTION, report, resultsIn, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const ALL_TESTS_PASS = "All tests pass — Proof: `pnpm test`";
const SECOND_SUITE_FAILURE = "second suite: 2 failed";

function judge(criterion: string, gates: string[]) {
  const found = { judged: gateCommandsProving(criterion, gates), alongside: gatesAskedAlongside(criterion, gates), isUncovered: leavesNamedCheckUncovered(criterion, gates) };
  console.log(`${criterion} | gates: ${gates.join(", ")} → ${JSON.stringify(found)}`);
  return found;
}

describe("\"All tests pass\" proven by one of the gates that may run tests", () => {
  it.each([
    [["pnpm test", "node --test"]],
    [["pnpm test", "make check"]],
    [["pnpm test", "cd web && pnpm lint && make check"]],
  ])("is left to the developer and QC with the gates %j", (gates) => {
    expect(judge(ALL_TESTS_PASS, gates)).toEqual({ judged: [], alongside: ["pnpm test"], isUncovered: true });
  });
});

describe("a criterion whose proof covers every gate that may run tests", () => {
  it.each([
    ["All tests pass — Proof: `pnpm test`, `node --test`", ["pnpm test", "node --test"], ["pnpm test", "node --test"]],
    ["All tests pass — Proof: `pnpm test`, `make check`", ["pnpm test", "make check"], ["pnpm test", "make check"]],
    ["All tests pass — Proof: the whole test suite passes", ["pnpm test", "node --import tsx --test"], ["pnpm test", "node --import tsx --test"]],
    [ALL_TESTS_PASS, ["pnpm typecheck", "pnpm lint", "pnpm build", "cd web && pnpm lint", "pnpm test"], ["pnpm test"]],
    ["Lint is clean — Proof: `pnpm lint`", ["pnpm lint", "node --test"], ["pnpm lint"]],
    ["All tests pass — Proof: `make check`", ["pnpm lint", "make check"], ["make check"]],
  ])("is judged by Agent Fleet: %s with the gates %j", (criterion, gates, judged) => {
    expect(judge(criterion, gates)).toEqual({ judged, alongside: [], isUncovered: false });
  });
});

describe("a test gate", () => {
  it.each([
    ["node --test", true],
    ["node --import tsx --test test/", true],
    ["node --test-only", false],
    ["node run.mjs --test", false],
  ])("%s: %s", (command, expected) => {
    expect(hasTestGate([command])).toBe(expected);
  });
});

describe("in a fleet run", () => {
  let work = "";
  let gate = "";

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "agent-fleet-second-suite-"));
    ({ gate } = createSuiteGate(work));
  });

  afterEach(() => removeFolder(work));

  it("asks QC about the tests and keeps its \"Chưa đạt\" when a second test gate already fails at the base commit", async () => {
    const script = join(work, "second.mjs");
    writeFileSync(script, `console.log(${JSON.stringify(SECOND_SUITE_FAILURE)});\nprocess.exit(1);\n`);
    const fleet = await openPlannedTask(work, gate, { suiteOutcome: "All tests pass", extraGates: [`node --test "${script.replaceAll("\\", "/")}"`] });
    await fleet.endDeveloper(1, "Goal: met");
    const { prompt } = (await fleet.agent(2)).input;
    const isAsked = prompt.slice(prompt.indexOf("The criteria:")).includes(`2. ${fleet.suiteCriterion}`);

    await fleet.endQc(2, report(`${PRICE_SECTION}\n\n### 2. ${fleet.suiteCriterion}\n\n**Kết quả:** Chưa đạt\n\n**Bằng chứng:** ${SECOND_SUITE_FAILURE}`));
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    // The next agent is running, or the task has ended: either way the round has been judged.
    await vi.waitFor(() => expect(fleet.started.length > 3 || ["done", "failed"].includes(fleet.task().stage)).toBe(true), WAIT);
    const [round] = fleet.task().ledger;
    const results = resultsIn(fleet.directory);
    console.log(`SECOND SUITE FAILS AT BASE: asked of QC=${isAsked}, gates passed=${fleet.task().verification?.passed}, stage=${fleet.task().stage}\nreport=${JSON.stringify(results)}\nmet=${JSON.stringify(round?.met)}\nnotMet=${JSON.stringify(round?.notMet)}`);
    expect(isAsked).toBe(true);
    expect(fleet.task().verification?.passed).toBe(true);
    expect(results).toContainEqual([fleet.suiteCriterion, "not-met"]);
    expect(round).toMatchObject({ met: [PRICE_CRITERION], notMet: [fleet.suiteCriterion] });
    expect(fleet.task().stage).not.toBe("done");
  }, TEST_TIMEOUT_MS);
});
