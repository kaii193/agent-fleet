import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptanceProofOf, criterionProofsOf, DEFAULT_ANTI_STUCK, type RunEvent } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asksForWholeSuite, gateCommandsProving, gatesAskedAlongside, refusesOnlyGates } from "../src/fleet-run-criteria.ts";
import { planProofs } from "../src/handover-gate.ts";
import { insertProofBlocks, withoutProofBlocks } from "../src/proof-blocks.ts";
import { createTask } from "./fixtures/fleet.ts";
import { createStateWithRepository, openFleet, removeFolder, tasksRootOf } from "./fixtures/reopenable-fleet.ts";

const WAIT = { timeout: 20_000, interval: 20 };
const TEST_TIMEOUT_MS = 60_000;
const SUITE_FAILURE = "FAIL cart.test.ts > adds VAT: expected 110 but got 100";
const PRICE = "The cart shows the price with VAT";
const SUITE = "Nothing else breaks";
const PRICE_CRITERION = `${PRICE} — Bằng chứng: Script \`node price.mjs\` prints 110`;

let work = "";
let suiteFails = "";
let gate = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-whole-suite-"));
  suiteFails = join(work, "suite.fails");
  const script = join(work, "suite.mjs");
  writeFileSync(script, `import { existsSync } from "node:fs";\nif (existsSync(${JSON.stringify(suiteFails)})) {\n  console.log(${JSON.stringify(SUITE_FAILURE)});\n  process.exit(1);\n}\nconsole.log("Tests 12 passed");\n`);
  gate = `node "${script.replaceAll("\\", "/")}"`;
});

afterEach(() => removeFolder(work));

const report = (sections: string) => `## Tiêu chí hoàn thành\n\n${sections}\n\nSummary: Mọi tiêu chí chạy đúng.\nVerdict: clear\n`;
const PRICE_SECTION = `### 1. ${PRICE_CRITERION}\n\n**Kết quả:** Đạt\n\n**Bằng chứng:** 110\n\n<sub>Lệnh: \`node -e "process.exit(0)"\`</sub>`;

async function openPlannedTask({ hasReview = true, suiteProof = `Script chạy \`${gate}\` và pass` } = {}) {
  const suiteCriterion = `${SUITE} — Bằng chứng: ${suiteProof}`;
  const base = await createStateWithRepository(work, [gate]);
  const [dev] = base.agents;
  if (!dev) throw new Error("The state has no developer");
  const steps = [{ role: "plan" as const, agentId: "planner", waitForApproval: false }, ...(base.workflows[0]?.steps ?? []).filter((step) => hasReview || step.role !== "review")];
  const state = { ...base, agents: [...base.agents, { ...dev, id: "planner", name: "Planner", role: "plan" as const }], workflows: base.workflows.map((workflow) => ({ ...workflow, steps })) };
  const events = new Map<string, RunEvent[]>();
  const instructions = new Map<string, string>();
  const fleet = await openFleet(work, state, {
    runLog: { append: (runId, event) => void events.set(runId, [...(events.get(runId) ?? []), event]), close: async () => undefined, read: async (runId) => events.get(runId) ?? [] },
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async (runId, _workspace, _project, text) => {
        instructions.set(runId, text ?? "");
        return null;
      },
    },
  });
  await createTask(fleet.orchestrator);
  const directory = join(tasksRootOf(work), fleet.task().id);
  const agent = async (index: number) => {
    await vi.waitFor(() => expect(fleet.started.length).toBeGreaterThan(index), WAIT);
    const started = fleet.started[index];
    if (!started) throw new Error(`Agent ${index} did not start`);
    return started;
  };
  const planner = await agent(0);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "plan.md"), `# Plan\n\n## Tiêu chí\n\n- ${PRICE_CRITERION}\n- ${suiteCriterion}\n\n## Decisions\n\n- None\n\n## Cần người làm\n\n- None\n`);
  writeFileSync(join(directory, "order.json"), JSON.stringify({ order: [["demo"]] }));
  planner.succeed();
  return {
    ...fleet,
    directory,
    suiteCriterion,
    agent,
    instructionsOf: (index: number) => instructions.get(fleet.run("dev", index).id) ?? "",
    async endDeveloper(index: number, finalText: string) {
      const developer = await agent(index);
      developer.input.onEvent({ kind: "assistant-text", text: "Goal set: the goal" });
      developer.succeed(finalText);
    },
    async endQc(index: number, text: string) {
      const qc = await agent(index);
      writeFileSync(join(directory, "review.md"), text);
      qc.succeed();
    },
  };
}

type PlannedFleet = Awaited<ReturnType<typeof openPlannedTask>>;

const resultsIn = (directory: string) => criterionProofsOf(acceptanceProofOf(readFileSync(join(directory, "review.md"), "utf8")) ?? "").map(({ criterion, result }) => [criterion, result]);

function expectSuiteLeftOut(goal: string, instructions: string, suiteCriterion: string): void {
  expect(goal).toContain(`except criterion 2, counted from the top of the list: Agent Fleet runs \`${gate}\` itself`);
  expect(goal).toContain("Every acceptance criterion in");
  expect(instructions).toContain(`Agent Fleet runs and judges these acceptance criteria itself, after you finish:\n2. ${suiteCriterion}`);
}

describe("a criterion proven by the whole test suite, in a task run by the daemon", () => {
  it("is not asked of the developer, who still has to prove every other criterion", async () => {
    const fleet = await openPlannedTask();
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    console.log(`GOAL SENT TO THE DEVELOPER:\n${developer.input.prompt}\n\nINSTRUCTIONS SENT TO THE DEVELOPER:\n${instructions}`);

    expectSuiteLeftOut(developer.input.prompt, instructions, fleet.suiteCriterion);
    const toProve = instructions.slice(instructions.indexOf("The acceptance criteria you must prove:"));
    expect(toProve).toContain(`1. ${PRICE_CRITERION}`);
    expect(toProve).not.toContain(SUITE);
  }, TEST_TIMEOUT_MS);

  it("is recorded as met when the gate passes, whatever QC writes about it, and the task goes on", async () => {
    const fleet = await openPlannedTask();
    await fleet.endDeveloper(1, "Goal: met");
    const qc = await fleet.agent(2);
    console.log(`After the developer: stage=${fleet.task().stage}, stopKind=${fleet.task().stopKind}`);
    expect(fleet.task()).toMatchObject({ stage: "reviewing", stopKind: null });
    expect(qc.input.prompt).toContain("Agent Fleet judges these criteria itself");
    expect(qc.input.prompt.slice(qc.input.prompt.indexOf("The criteria:"))).not.toContain(SUITE);

    await fleet.endQc(2, report(`${PRICE_SECTION}\n\n### 2. ${fleet.suiteCriterion}\n\n**Kết quả:** Chưa đạt\n\nQC could not run it.`));
    await vi.waitFor(() => expect(fleet.task().stage).toBe("done"), WAIT);
    console.log(`After QC: stage=${fleet.task().stage}, met=${JSON.stringify(fleet.task().ledger.at(-1)?.met)}\n${readFileSync(join(fleet.directory, "review.md"), "utf8")}`);

    expect(resultsIn(fleet.directory)).toEqual([[PRICE_CRITERION, "met"], [fleet.suiteCriterion, "met"]]);
    expect(fleet.task().ledger.at(-1)).toMatchObject({ met: [PRICE_CRITERION, fleet.suiteCriterion], notMet: [] });
    expect(fleet.task().proofChecks).toContainEqual(expect.objectContaining({ criterion: fleet.suiteCriterion, strength: "rerun", command: gate }));
  }, TEST_TIMEOUT_MS);

  const failTheSuite = async (fleet: PlannedFleet) => {
    await fleet.agent(1);
    writeFileSync(suiteFails, "");
    await fleet.endDeveloper(1, "Goal: met");
    return fleet.agent(2);
  };

  it("is recorded as not met when the gate fails, and the developer gets the command's output to fix", async () => {
    const fleet = await openPlannedTask();
    const fixer = await failTheSuite(fleet);
    const instructions = fleet.instructionsOf(-1);
    const outputPath = fleet.task().verification?.path ?? "";
    const output = readFileSync(outputPath, "utf8");
    console.log(`After the gate failed: stage=${fleet.task().stage}, notMet=${JSON.stringify(fleet.task().ledger.at(-1)?.notMet)}\n\nINSTRUCTIONS OF THE FIX ROUND:\n${instructions}\n\nOUTPUT IT NAMES (${outputPath}):\n${output}`);

    expect(fleet.runs("dev")).toHaveLength(2);
    expect(fleet.runs("review")).toHaveLength(0);
    expect(fleet.task()).toMatchObject({ stage: "developing", stopKind: null });
    expect(fleet.task().ledger.at(-1)).toMatchObject({ met: [], notMet: [fleet.suiteCriterion] });
    expect(instructions).toContain(`they are not met yet:\n2. ${fleet.suiteCriterion}`);
    expect(instructions).toContain(`real output is in ${outputPath}`);
    expect(fleet.run("dev", -1).extraDirs).toContain(fleet.directory);
    expect(output).toContain(SUITE_FAILURE);
    expectSuiteLeftOut(fixer.input.prompt, instructions, fleet.suiteCriterion);

    rmSync(suiteFails);
    await fleet.endDeveloper(2, "Goal: met");
    await fleet.endQc(3, report(PRICE_SECTION));
    await vi.waitFor(() => expect(fleet.task().stage).toBe("done"), WAIT);
    expect(fleet.task().ledger.at(-1)?.met).toContain(fleet.suiteCriterion);
  }, TEST_TIMEOUT_MS);

  it("is not met when the gate already failed before the task's changes", async () => {
    writeFileSync(suiteFails, "");
    const fleet = await openPlannedTask();
    await fleet.endDeveloper(1, "Goal: met");
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    console.log(`Gate broken from the start: notMet=${JSON.stringify(fleet.task().ledger[0]?.notMet)}`);
    expect(fleet.task().ledger[0]?.notMet).toEqual([fleet.suiteCriterion]);
  }, TEST_TIMEOUT_MS);

  it("still stops the task when the developer may not run another command it needs", async () => {
    const fleet = await openPlannedTask();
    await fleet.endDeveloper(1, "Goal: blocked — permission: `docker compose up` was refused");
    await vi.waitFor(() => expect(fleet.task().stopKind).toBe("blocked"), WAIT);
    console.log(`Another command refused: stage=${fleet.task().stage}, stopKind=${fleet.task().stopKind}\n${fleet.task().failureReason}`);

    expect(fleet.task()).toMatchObject({ stage: "failed", stopKind: "blocked", failureKind: "permission" });
    expect(fleet.task().failureReason).toContain("reported the work cannot be done here: permission: `docker compose up` was refused");
    expect(fleet.started).toHaveLength(2);
    expect(existsSync(join(fleet.directory, "review.md"))).toBe(false);
  }, TEST_TIMEOUT_MS);

  it("goes on to review when the developer reports the gate itself as the refused command", async () => {
    const fleet = await openPlannedTask();
    await fleet.endDeveloper(1, `Goal: blocked — permission: \`${gate}\` is not mine to run`);
    await fleet.agent(2);
    console.log(`The gate refused: stage=${fleet.task().stage}, stopKind=${fleet.task().stopKind}`);
    expect(fleet.runs("review")).toHaveLength(1);
    expect(fleet.task()).toMatchObject({ stage: "reviewing", stopKind: null });
  }, TEST_TIMEOUT_MS);

  it("stays with the developer and QC when it also asks for something no gate shows", async () => {
    const fleet = await openPlannedTask({ suiteProof: `\`${gate}\`, sau đó mở trang giỏ hàng thấy giá 110` });
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    console.log(`Mixed criterion, goal:\n${developer.input.prompt}\n\nMixed criterion, checks:\n${instructions.slice(instructions.indexOf("Agent Fleet also runs"), instructions.indexOf("A command that takes"))}`);
    expect(developer.input.prompt).not.toContain("except criterion");
    expect(instructions).toContain(`1. ${PRICE_CRITERION}\n2. ${fleet.suiteCriterion}`);
    expect(instructions).toContain(`prove everything else they ask for:\n2. ${fleet.suiteCriterion}`);
    await fleet.endDeveloper(1, "Goal: met");
    const qc = await fleet.agent(2);
    expect(qc.input.prompt.slice(qc.input.prompt.indexOf("The criteria:"))).toContain(fleet.suiteCriterion);
    await fleet.endQc(2, report(`${PRICE_SECTION}\n\n### 2. ${fleet.suiteCriterion}\n\n**Kết quả:** Chưa đạt\n\n**Bằng chứng:** giá 100`).replace("Verdict: clear", "Verdict: blocking"));
    await vi.waitFor(() => expect(fleet.task().ledger).toHaveLength(1), WAIT);
    console.log(`Gate passes, page is wrong: notMet=${JSON.stringify(fleet.task().ledger[0]?.notMet)}`);
    expect(fleet.task().ledger[0]?.notMet).toEqual([fleet.suiteCriterion]);
  }, TEST_TIMEOUT_MS);

  it("stays in the developer's goal in a workflow with no review step, where Agent Fleet runs no gate", async () => {
    const fleet = await openPlannedTask({ hasReview: false });
    const developer = await fleet.agent(1);
    const instructions = fleet.instructionsOf(0);
    console.log(`No review step, goal:\n${developer.input.prompt}\n\nNo review step, checks:\n${instructions.slice(instructions.indexOf("This workflow has no review step"), instructions.indexOf("A command that takes"))}`);
    expect(developer.input.prompt).not.toContain("except criterion");
    expect(developer.input.prompt).toContain(`\`${gate}\` is yours to run`);
    expect(instructions).toContain(`1. ${PRICE_CRITERION}\n2. ${fleet.suiteCriterion}`);
    expect(instructions).toContain(`Run \`${gate}\` yourself, once, at the end`);
    expect(instructions).not.toContain("Do not run them yourself");
    expect(instructions).toContain("The exception is criterion 2,");
    expect(instructions).not.toContain("Agent Fleet runs and judges these acceptance criteria itself");
    await fleet.endDeveloper(1, "Goal: met");
    await vi.waitFor(() => expect(fleet.task().stage).toBe("done"), WAIT);
  }, TEST_TIMEOUT_MS);

  it("stops the task when the gate is refused in a workflow with no review step, since nobody else runs it", async () => {
    const fleet = await openPlannedTask({ hasReview: false });
    await fleet.endDeveloper(1, `Goal: blocked — permission: \`${gate}\``);
    await vi.waitFor(() => expect(fleet.task().stopKind).toBe("blocked"), WAIT);
    console.log(`No review step, the gate refused: stage=${fleet.task().stage}, stopKind=${fleet.task().stopKind}\n${fleet.task().failureReason}`);
    expect(fleet.task().stage).toBe("failed");
  }, TEST_TIMEOUT_MS);

  it("does not refuse the task at intake because the gate already passes", async () => {
    const base = await createStateWithRepository(work, [gate]);
    const state = { ...base, repositorySettings: base.repositorySettings.map((settings) => ({ ...settings, antiStuck: { ...DEFAULT_ANTI_STUCK, probeAcceptance: true } })) };
    const { orchestrator } = await openFleet(work, state);
    const draft = (command: string) => ({ proofs: [command], homeProjectId: "p1", title: "Task", description: `Do it.\n\nDone when:\n- ${SUITE} — Proof: \`${command}\``, goal: null, mode: { kind: "workflow" as const, workflowId: "two" }, priority: "P2" as const, risk: "low" as const, dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null });
    const byGate = await orchestrator.checkTask(draft(gate));
    const byOther = await orchestrator.checkTask(draft('node -e "0"'));
    console.log(`Intake: gate → ${JSON.stringify(byGate.proofPlan)}; another passing command → ${JSON.stringify(byOther.proofPlan)}`);
    expect(byGate.proofPlan).toEqual([expect.objectContaining({ status: "gate", command: gate })]);
    expect(byGate.gaps.join("\n")).not.toContain("đã pass");
    expect(byOther.proofPlan).toEqual([expect.objectContaining({ status: "passes" })]);
  }, TEST_TIMEOUT_MS);
});

describe("gateCommandsProving", () => {
  const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
  const by = (proof: string, gates = GATES) => gateCommandsProving(`It works — Proof: ${proof}`, gates);

  it.each([
    ["`pnpm test`", ["pnpm test"]],
    ["pnpm test", ["pnpm test"]],
    ["Script chạy `pnpm run test`, pass", ["pnpm test"]],
    ["`pnpm lint` và `pnpm test`", ["pnpm lint", "pnpm test"]],
    ["`pnpm lint && pnpm test`", ["pnpm lint", "pnpm test"]],
    ["chạy toàn bộ bộ test", ["pnpm test"]],
    ["the whole test suite passes (`npx vitest run`)", ["pnpm test"]],
    ["toàn bộ bộ test của repository", ["pnpm test"]],
    ["`pnpm lint` và toàn bộ bộ test", ["pnpm lint", "pnpm test"]],
    ["Chạy pnpm test, pass", ["pnpm test"]],
    ["Script: `pnpm test`; output cho thấy mọi test đều pass, không lỗi", ["pnpm test"]],
    ["the full test suite in this repository still passes, with no failures", ["pnpm test"]],
  ])("Agent Fleet judges: %s", (proof, expected) => expect(by(proof)).toEqual(expected));

  it.each([
    "`pnpm test` và `pnpm exec vitest run a.test.ts`",
    "`pnpm exec vitest run a.test.ts`",
    "toàn bộ bộ test trong cart.test.ts",
    "all tests of the cart",
    "toàn bộ bộ test và `pnpm demo`",
    "ảnh chụp trang chủ, và `pnpm test`",
    "không cần chạy toàn bộ bộ test",
    "`pnpm test || true`",
    "a script prints the price",
    "`pnpm test` (kiểm tay)",
    "Script in ra giá 110, và toàn bộ bộ test pass",
    "Script gọi job rồi in kết quả; all tests pass",
    "`pnpm test`, sau đó mở trang giỏ hàng thấy giá 110",
    "Script in kết quả, `pnpm test` pass",
    "Script pass và toàn bộ bộ test pass",
    "toàn bộ bộ test pass; curl trả về 200",
    "pnpm test packages/cart",
    "pnpm test || true",
    "không chạy `pnpm test`",
    "pnpm test:e2e",
  ])("the developer proves: %s", (proof) => expect(by(proof)).toEqual([]));

  it("knows the gate a criterion asks for next to something the developer must show", () => {
    const alongside = (proof: string, gates = GATES) => gatesAskedAlongside(`It works — Proof: ${proof}`, gates);
    expect(["Script in ra giá 110, và toàn bộ bộ test pass", "`pnpm test`, sau đó mở trang giỏ hàng thấy giá 110"].map((proof) => alongside(proof))).toEqual([["pnpm test"], ["pnpm test"]]);
    expect(["`pnpm test`", "không cần chạy `pnpm test`, chỉ ảnh chụp", "ảnh chụp", "`pnpm test` (kiểm tay)", "pnpm test:e2e"].map((proof) => alongside(proof))).toEqual([[], [], [], [], []]);
  });

  it("leaves the whole suite to the developer when no gate runs tests", () => {
    expect(by("`pnpm lint` và toàn bộ bộ test", ["pnpm lint"])).toEqual([]);
    expect(by("toàn bộ bộ test", ["pnpm lint", "tsc -p tsconfig.test.json"])).toEqual([]);
    expect(asksForWholeSuite("It works — Proof: toàn bộ bộ test")).toBe(true);
  });

  it("does not split a gate that can hide a failed part, or that runs in another folder", () => {
    expect(by("`pnpm test`", ["pnpm test; pnpm lint"])).toEqual([]);
    expect(by("`pnpm test`", ["cd web && pnpm test"])).toEqual([]);
    expect(by("`pnpm test`", ["pnpm lint && pnpm test"])).toEqual(["pnpm lint && pnpm test"]);
  });

  it("reads which command a blocked developer was refused", () => {
    expect(["pnpm test", "`pnpm test` — denied", "pnpm run test (denied)", "`pnpm test` was refused: Agent Fleet runs it itself", "không được phép chạy `pnpm test`"].map((reason) => refusesOnlyGates(reason, GATES))).toEqual([true, true, true, true, true]);
    expect(["docker ps", "`pnpm test` and `docker ps`", "pnpm test packages/a", "`pnpm test` bị từ chối, docker cũng vậy", "pnpm test, docker ps", "permission denied"].map((reason) => refusesOnlyGates(reason, GATES))).toEqual([false, false, false, false, false, false]);
  });

  it("asks for no planned command at intake, and still for one for every other criterion", () => {
    const { proofPlan, problems } = planProofs(["a — Proof: `pnpm test`", "b — Proof: a script"], [null, null], [], ["*"], undefined, [GATES]);
    expect(proofPlan.map(({ status }) => status)).toEqual(["gate", "none"]);
    expect(problems).toHaveLength(1);
  });

  it("asks for no planned command at intake when a gate of another repository of the workspace proves it", () => {
    const { proofPlan } = planProofs(["a — Proof: `make check`"], [null], [], ["*"], undefined, [GATES, ["make check"]]);
    expect(proofPlan).toEqual([expect.objectContaining({ status: "gate", command: "make check" })]);
  });
});

describe("Agent Fleet's own blocks in QC's report", () => {
  const FENCED = "### 1. A\n\n**Kết quả:** Đạt\n\n```\n## printed by the program\nSummary: x\n```";

  it("go at the end of the section, before the summary, past headings inside a code fence", () => {
    const text = insertProofBlocks(report(FENCED), ["### 2. B\n\n**Kết quả:** Đạt"]);
    expect(criterionProofsOf(acceptanceProofOf(text) ?? "").map(({ criterion }) => criterion)).toEqual(["A", "B"]);
    expect(text.trimEnd().endsWith("Verdict: clear")).toBe(true);
    expect(insertProofBlocks(withoutProofBlocks(text, ["B"]), ["### 2. B\n\n**Kết quả:** Đạt"])).toBe(text);
  });

  it("make the section when QC left it out", () => {
    const text = insertProofBlocks("Seen.\n\nSummary: ok\nVerdict: clear\n", ["### 1. B\n\n**Kết quả:** Đạt"]);
    expect(criterionProofsOf(acceptanceProofOf(text) ?? "")).toHaveLength(1);
  });
});
