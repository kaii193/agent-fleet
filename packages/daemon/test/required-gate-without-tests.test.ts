import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPlannedTask, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const EMPTY_RUN = "No test files found, exiting with code 0";

let work = "";
let gate = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-empty-gate-"));
  const script = join(work, "empty-suite.mjs");
  writeFileSync(script, `console.log(${JSON.stringify(EMPTY_RUN)});\n`);
  gate = `node "${script.replaceAll("\\", "/")}"`;
});

afterEach(() => removeFolder(work));

describe("a gate that exits 0 without running a test", () => {
  it("leaves the criterion that asks for it not met, and the work goes back to the developer without a QC run", async () => {
    const fleet = await openPlannedTask(work, gate);
    await fleet.endDeveloper(1, "Goal: met");
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    await fleet.agent(2);
    const { stage, verification, ledger } = fleet.task();
    const output = readFileSync(verification?.path ?? "", "utf8");
    console.log(`Gate: ${gate}\nstage=${stage}\nverification=${JSON.stringify(verification)}\nmet=${JSON.stringify(ledger[0]?.met)}\nnotMet=${JSON.stringify(ledger[0]?.notMet)}\nruns: dev=${fleet.runs("dev").length}, review=${fleet.runs("review").length}\n\nOUTPUT FOR THE DEVELOPER:\n${output}`);

    expect(verification).toMatchObject({ passed: false, passing: [] });
    expect(ledger[0]).toMatchObject({ met: [], notMet: [fleet.suiteCriterion] });
    expect(stage).toBe("developing");
    expect(fleet.runs("dev")).toHaveLength(2);
    expect(fleet.runs("review")).toHaveLength(0);
    expect(output).toContain(EMPTY_RUN);
    expect(output).toContain("the task is not done until it passes with at least one test run");
  }, TEST_TIMEOUT_MS);

  it("does not fail the check when no criterion asks for it", async () => {
    const fleet = await openPlannedTask(work, gate, { suiteOutcome: "The cart shows the total", suiteProof: "Script `node total.mjs` prints 220" });
    await fleet.endDeveloper(1, "Goal: met");
    await fleet.agent(2);

    expect(fleet.task().verification).toMatchObject({ passed: true, passing: [] });
    expect(fleet.runs("review")).toHaveLength(1);
  }, TEST_TIMEOUT_MS);
});
