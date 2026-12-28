import { describe, expect, it } from "vitest";
import type { PlannedProof } from "@agent-fleet/shared";
import handoverGate from "../../../../daemon/src/handover-gate.ts?raw";
import orchestrator from "../../../../daemon/src/orchestrator.ts?raw";
import fleetFixture from "../../../../daemon/test/fixtures/fleet.ts?raw";

interface CheckResult {
  command: string;
  exitCode: number | null;
  isTimedOut: boolean;
  tail: string;
}

interface GateModule {
  filesNamedIn(command: string): string[];
  probeOutcomeOf(result: CheckResult, fileExists: (file: string) => boolean): { outcome: string };
  planProofs(criteria: string[], plan: (string | null)[], probed: null, allowed: string[], place: string | undefined, gateLists: string[][]): { proofPlan: PlannedProof[]; problems: string[] };
}

// Loaded this way because a plain import would type-check the daemon's code without Node's types.
const [gateModule] = Object.values(import.meta.glob<GateModule>("../../../../daemon/src/handover-gate.ts", { eager: true }));
if (!gateModule) throw new Error("handover-gate.ts was not found");
const { filesNamedIn, planProofs, probeOutcomeOf } = gateModule;

const CONFLICT_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})/m;

describe("the files that were in conflict", () => {
  it.each([["handover-gate.ts", handoverGate], ["orchestrator.ts", orchestrator], ["fixtures/fleet.ts", fleetFixture]])("%s has no conflict marker left", (_name, source) => {
    expect(source).not.toMatch(CONFLICT_MARKER);
  });

  it("handover-gate.ts keeps the import of each side", () => {
    expect(handoverGate).toContain('import { testNamesIn } from "./test-selectors.ts";');
    expect(handoverGate).toContain('import { gateCommandsProving } from "./fleet-run-criteria.ts";');
  });

  it("orchestrator.ts keeps the required gates of master and the empty runs of the pull request", () => {
    expect(orchestrator).toContain("verifyTask(taskId: string, requiredGates: readonly GateCheck[])");
    expect(orchestrator).toContain("if (!isFailing(result)) {");
    expect(orchestrator).toContain("if (!passedWithoutTests(result)) passing.push(");
  });

  it("fixtures/fleet.ts has one way to end a run, and the wait of master", () => {
    expect(fleetFixture).toContain("export const WAIT =");
    expect(fleetFixture.match(/\bsucceed\(/g)).toHaveLength(1);
    expect(fleetFixture.match(/\bsucceed: \(/g)).toHaveLength(1);
  });
});

describe("what the pull request changed", () => {
  it("finds the test a command picks by name", () => {
    expect(filesNamedIn("pnpm exec vitest run cart")).toEqual(["cart"]);
  });

  it("takes a command that exits 0 without running a test as not written yet", () => {
    const emptyRun = { command: "pnpm exec vitest run cart --passWithNoTests", exitCode: 0, isTimedOut: false, tail: "No test files found, exiting with code 0" };
    expect(probeOutcomeOf(emptyRun, () => true).outcome).toBe("unwritten");
  });
});

describe("what master changed", () => {
  it("leaves a criterion proven by the repository's gate to Agent Fleet", () => {
    const { proofPlan, problems } = planProofs(["Nothing else breaks — Proof: `pnpm test`"], [null], null, ["*"], undefined, [["pnpm test"]]);
    expect(proofPlan).toMatchObject([{ status: "gate", command: "pnpm test" }]);
    expect(problems).toEqual([]);
  });
});
