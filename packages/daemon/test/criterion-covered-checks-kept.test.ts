import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving, gatesAskedAlongside } from "../src/fleet-run-criteria.ts";
import { createSuiteGate, openPlannedTask, PRICE_CRITERION, PRICE_SECTION, report, resultsIn, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
const CHAINED_GATE = "pnpm lint && pnpm test";
const GATE_IN_FOLDER = "cd web && pnpm lint && pnpm test";

function expectJudged(outcome: string, proof: string[], gates: string[], judged = proof): void {
  const criterion = `${outcome} — Proof: ${proof.map((command) => `\`${command}\``).join(", ")}`;
  const found = { judged: gateCommandsProving(criterion, gates), alongside: gatesAskedAlongside(criterion, gates) };
  console.log(`${criterion} | gates: ${gates.join(", ")} → ${JSON.stringify(found)}`);
  expect(found).toEqual({ judged, alongside: [] });
}

describe("a criterion whose proof runs every check it names", () => {
  it.each([
    ["All tests pass", ["pnpm test"]],
    ["Lint is clean", ["pnpm lint"]],
    ["The lint check still passes", ["pnpm lint"]],
    ["The `pnpm lint` gate still passes", ["pnpm lint"]],
    ["Toàn bộ bộ test và mọi lệnh kiểm thử vẫn pass", ["pnpm test"]],
    ["typecheck, lint and tests still pass", GATES],
    ["The repository's checks still pass", GATES],
    ["Mọi lệnh kiểm chung của repository vẫn pass", GATES],
  ])("is judged by Agent Fleet: %s", (outcome, proof) => expectJudged(outcome, proof, GATES));

  it("is judged when the gate runs the named check among others", () => {
    expectJudged("Tests pass", ["pnpm test"], [CHAINED_GATE], [CHAINED_GATE]);
    expectJudged("lint and tests pass", [GATE_IN_FOLDER], [GATE_IN_FOLDER]);
    expectJudged("Tests pass", [GATE_IN_FOLDER], [GATE_IN_FOLDER]);
  });

  it("takes a gate of an unknown kind for the tests when no other gate runs any", () => {
    expectJudged("All tests pass", ["make check"], ["pnpm lint", "make check"]);
  });
});

describe("in a fleet run", () => {
  let work = "";

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "agent-fleet-covered-"));
  });

  afterEach(() => removeFolder(work));

  it("a criterion about lint and tests, proven by both gates, is not asked of QC and ends met", async () => {
    const { gate } = createSuiteGate(work);
    const script = join(work, "lint.mjs");
    writeFileSync(script, 'console.log("lint: clean");\n');
    const lintGate = `node "${script.replaceAll("\\", "/")}"`;
    const fleet = await openPlannedTask(work, gate, { suiteOutcome: "lint and tests still pass", suiteProof: `\`${lintGate}\`, \`${gate}\``, extraGates: [lintGate] });
    await fleet.endDeveloper(1, "Goal: met");
    const { prompt } = (await fleet.agent(2)).input;
    expect(prompt.slice(prompt.indexOf("The criteria:"))).not.toContain("lint and tests still pass");

    await fleet.endQc(2, report(PRICE_SECTION));
    await vi.waitFor(() => expect(fleet.task().stage).toBe("done"), WAIT);
    console.log(`BOTH GATES PASS: stage=${fleet.task().stage}, met=${JSON.stringify(fleet.task().ledger.at(-1)?.met)}`);
    expect(fleet.task().ledger.at(-1)).toMatchObject({ met: [PRICE_CRITERION, fleet.suiteCriterion], notMet: [] });
    expect(resultsIn(fleet.directory)).toContainEqual([fleet.suiteCriterion, "met"]);
  }, TEST_TIMEOUT_MS);
});
