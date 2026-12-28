import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ANTI_STUCK } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateCommandsProving, gatesAskedAlongside } from "../src/fleet-run-criteria.ts";
import { planProofs } from "../src/handover-gate.ts";
import { createSuiteGate, openPlannedTask, PRICE_SECTION, report, TEST_TIMEOUT_MS, WAIT } from "./fixtures/planned-fleet.ts";
import { createStateWithRepository, openFleet, removeFolder } from "./fixtures/reopenable-fleet.ts";

const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
const BEHAVIOUR = "Giỏ hàng hiện giá có VAT";
const ALREADY_PASSES = "đã pass trên nhánh đích, nên không chứng minh được thay đổi";

let work = "";
let gate = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-behaviour-"));
  ({ gate } = createSuiteGate(work));
});

afterEach(() => removeFolder(work));

const openBehaviourTask = (hasReview = true) => openPlannedTask(work, gate, { hasReview, suiteOutcome: BEHAVIOUR });

describe("a criterion that promises new behaviour and names only a gate as its proof", () => {
  it("is reported at intake, because the gate already passes on the target branch", () => {
    const { proofPlan, problems } = planProofs([`${BEHAVIOUR} — Bằng chứng: \`pnpm test\``], ["pnpm test"], [{ command: "pnpm test", outcome: "passes", detail: "" }], ["*"], undefined, [GATES]);
    expect(proofPlan).toEqual([expect.objectContaining({ status: "passes", command: "pnpm test" })]);
    expect(problems).toEqual([expect.stringContaining(ALREADY_PASSES)]);
  });

  it("is reported by check_task, which really runs the gate on the target branch", async () => {
    const base = await createStateWithRepository(work, [gate]);
    const state = { ...base, repositorySettings: base.repositorySettings.map((settings) => ({ ...settings, antiStuck: { ...DEFAULT_ANTI_STUCK, probeAcceptance: true } })) };
    const { orchestrator } = await openFleet(work, state);
    const checked = await orchestrator.checkTask({ proofs: [gate], homeProjectId: "p1", title: "Task", description: `Do it.\n\nDone when:\n- ${BEHAVIOUR} — Bằng chứng: \`${gate}\``, goal: null, mode: { kind: "workflow", workflowId: "two" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null });
    console.log(`INTAKE: ready=${checked.ready}\n${JSON.stringify(checked.proofPlan)}\n${checked.gaps.join("\n")}`);
    expect(checked.ready).toBe(false);
    expect(checked.proofPlan).toEqual([expect.objectContaining({ status: "passes", command: gate })]);
    expect(checked.gaps.join("\n")).toContain(ALREADY_PASSES);
  }, TEST_TIMEOUT_MS);

  it("is the developer's to prove and QC's to test, with only the gate left to Agent Fleet", async () => {
    const fleet = await openBehaviourTask();
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    expect(developer.input.prompt).not.toContain("except criterion");
    expect(instructions).not.toContain("Agent Fleet runs and judges these acceptance criteria itself");
    expect(instructions.slice(instructions.indexOf("The acceptance criteria:"))).toContain(`2. ${fleet.suiteCriterion}`);
    expect(instructions).toContain("A passing gate does not show new behaviour");
    expect(instructions).toContain(`prove everything else they ask for:\n2. ${fleet.suiteCriterion}`);

    await fleet.endDeveloper(1, "Goal: met");
    const { prompt } = (await fleet.agent(2)).input;
    const gateLine = prompt.split("\n").find((line) => line.startsWith("Criterion 2 also asks for a gate"));
    console.log(`DEVELOPER:\n${instructions.slice(instructions.indexOf("These criteria are yours"), instructions.indexOf("A command that takes"))}\nQC:\n${gateLine}`);
    expect(prompt).not.toContain("Agent Fleet judges these criteria itself");
    expect(prompt.slice(prompt.indexOf("The criteria:"))).toContain(`2. ${fleet.suiteCriterion}`);
    expect(gateLine).toContain("take that part from Agent Fleet's run above");
    expect(gateLine).toContain("A green gate alone never passes it");
  }, TEST_TIMEOUT_MS);

  it.each([
    ["QC writes nothing about it", () => report(PRICE_SECTION)],
    ["QC finds it does not work", (criterion: string) => report(`${PRICE_SECTION}\n\n### 2. ${criterion}\n\n**Kết quả:** Chưa đạt\n\n**Bằng chứng:** giá 100`).replace("Verdict: clear", "Verdict: blocking")],
  ])("is not recorded as met by a green gate when the developer changed nothing and %s", async (_case, reportOf) => {
    const fleet = await openBehaviourTask();
    await fleet.endDeveloper(1, "Goal: met");
    await fleet.endQc(2, reportOf(fleet.suiteCriterion));
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    // The next agent is running, or the task has ended: either way the round has been judged.
    await vi.waitFor(() => expect(fleet.started.length > 3 || ["done", "failed"].includes(fleet.task().stage)).toBe(true), WAIT);
    const [round] = fleet.task().ledger;
    console.log(`${_case}: gates passed=${fleet.task().verification?.passed}, stage=${fleet.task().stage}, met=${JSON.stringify(round?.met)}, notMet=${JSON.stringify(round?.notMet)}`);
    expect(fleet.task().verification?.passed).toBe(true);
    expect(round?.met).not.toContain(fleet.suiteCriterion);
    expect(fleet.task().stage).not.toBe("done");
  }, TEST_TIMEOUT_MS);

  it("asks the developer for the gate and the behaviour in a workflow with no review step", async () => {
    const fleet = await openBehaviourTask(false);
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    expect(developer.input.prompt).toContain(`\`${gate}\` is yours to run`);
    expect(developer.input.prompt).toContain("the behaviour a criterion promises must be shown too");
    expect(instructions).toContain(`Run \`${gate}\` yourself, once, at the end`);
    expect(instructions).toContain("A passing gate does not show new behaviour");
  }, TEST_TIMEOUT_MS);
});

describe("the outcomes Agent Fleet never judges from its gates", () => {
  it.each([
    BEHAVIOUR,
    "Name shown",
    "It works",
    "must not break",
    "Nothing else breaks and the cart shows VAT",
    "must not break: the cart now shows VAT",
    "đăng nhập vẫn chạy (must not break)",
    "The new tests pass",
    "The test passes",
    "All tests of the cart pass",
    "The e2e tests pass",
    "`pnpm test:e2e` still passes",
    "tests do not pass",
    "No tests pass",
    "No regression tests pass",
    "Nothing breaks when the cart is empty",
    "Existing behaviour is unchanged when the cart is empty",
    "The gates run",
    "Không có gì khác bị hỏng và giá có VAT",
    "Các chức năng khác vẫn chạy như cũ khi giỏ hàng trống",
    "Không test nào pass",
  ])("%s", (outcome) => {
    const criterion = `${outcome} — Proof: \`pnpm test\``;
    expect(gateCommandsProving(criterion, GATES)).toEqual([]);
    expect(gatesAskedAlongside(criterion, GATES)).toEqual(["pnpm test"]);
  });
});
