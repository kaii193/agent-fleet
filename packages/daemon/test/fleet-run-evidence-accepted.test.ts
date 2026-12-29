import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving } from "../src/fleet-run-criteria.ts";
import { createSuiteGate, openPlannedTask, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const PYTHON_GATES = ["python -m compileall -q app scripts", "python -m ruff check app scripts", "python -m pytest -q"];
const diagnosisWith = (onlyGateOutput: string, needed: string) => `The goal check was not met.\n\n## Next approach\n\nNone.\n\n${onlyGateOutput}Summary: Cần chọn mức thuế.\nNeeded: ${needed}\nDiagnosis: spec\n`;
const ONLY_GATE_OUTPUT = diagnosisWith("Only gate output missing: yes\n", "nothing");
const QUESTION = "choose the VAT rate, 8% or 10%";

let work = "";
let gate = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-evidence-"));
  ({ gate } = createSuiteGate(work));
});

afterEach(() => removeFolder(work));

const openWith = (suiteOutcome: string) => openPlannedTask(work, gate, { suiteOutcome });

// The goal check never accepts the work, and the diagnosis finds no fault in the code.
async function endWithDiagnosis(fleet: Awaited<ReturnType<typeof openWith>>, report: string) {
  await fleet.endDeveloper(1, "Goal: not met — the suite was not run in this session");
  const diagnosis = await fleet.agent(2);
  writeFileSync(join(fleet.directory, "diagnosis.md"), report);
  diagnosis.succeed();
  return diagnosis.input.prompt;
}

describe("a repository whose gates byte-compile the code next to its test suite", () => {
  it.each(["Toàn bộ bộ test vẫn pass, không có gì khác bị hỏng.", "The whole test suite still passes"])("has the suite's criterion judged by Agent Fleet: %s", (outcome) => {
    expect(gateCommandsProving(`${outcome} — Bằng chứng: \`python -m pytest -q\``, PYTHON_GATES)).toEqual(["python -m pytest -q"]);
  });

  it.each(["python -m compileall -q app tests", "python -m py_compile tests/test_cart.py"])("is not held back by byte-compiling the tests: %s", (gate) => {
    expect(gateCommandsProving("The whole test suite still passes — Proof: `python -m pytest -q`", [gate, "python -m pytest -q"])).toEqual(["python -m pytest -q"]);
  });

  it("still leaves it to the developer when an unknown gate may run other tests", () => {
    expect(gateCommandsProving("The whole test suite still passes — Proof: `python -m pytest -q`", [...PYTHON_GATES, "make check"])).toEqual([]);
  });
});

describe("a criterion of the developer's that also names a gate", () => {
  it("does not hold the goal for output only Agent Fleet makes", async () => {
    const fleet = await openWith("Giỏ hàng hiện giá có VAT");
    const { prompt } = (await fleet.agent(1)).input;

    expect(prompt).toContain(`Criterion 2 also names \`${gate}\` as evidence`);
    expect(prompt).toContain("its missing output never makes this goal not met");
  }, TEST_TIMEOUT_MS);

  it("goes to the review when only the output of that gate was missing, without asking a person", async () => {
    const fleet = await openWith("Giỏ hàng hiện giá có VAT");
    expect(await endWithDiagnosis(fleet, ONLY_GATE_OUTPUT)).toContain("Only gate output missing: yes");

    await vi.waitFor(() => expect(fleet.runs("review")).toHaveLength(1), WAIT);
    expect(fleet.task()).toMatchObject({ stage: "reviewing", personTodos: [], recovery: null, failureSummary: null });
    expect(fleet.task().specEscape ?? null).toBeNull();
    expect(fleet.task().verification?.passed).toBe(true);
  }, TEST_TIMEOUT_MS);

  it.each([
    ["the diagnosis does not say so", diagnosisWith("", "nothing")],
    ["the diagnosis says something else is missing", diagnosisWith("Only gate output missing: no\n", QUESTION)],
    ["a person still has to choose", diagnosisWith("Only gate output missing: yes\n", QUESTION)],
  ])("still asks a person when %s", async (_case, report) => {
    const fleet = await openWith("Giỏ hàng hiện giá có VAT");
    await endWithDiagnosis(fleet, report);

    await vi.waitFor(() => expect(fleet.task().specEscape?.reason).toBe("Cần chọn mức thuế."), WAIT);
    expect(fleet.runs("review")).toHaveLength(0);
    if (report.includes(QUESTION)) expect(fleet.task().personTodos.join()).toContain(QUESTION);
  }, TEST_TIMEOUT_MS);

  it("still asks a person when no criterion waits for a check Agent Fleet runs", async () => {
    const fleet = await openWith("Nothing else breaks");
    await endWithDiagnosis(fleet, ONLY_GATE_OUTPUT);

    await vi.waitFor(() => expect(fleet.task().specEscape?.reason).toBe("Cần chọn mức thuế."), WAIT);
    expect(fleet.runs("review")).toHaveLength(0);
  }, TEST_TIMEOUT_MS);
});
