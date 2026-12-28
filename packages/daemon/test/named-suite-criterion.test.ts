import { describe, expect, it } from "vitest";
import { gateCommandsProving, gatesAskedAlongside } from "../src/fleet-run-criteria.ts";

const GATES = ["pnpm typecheck", "pnpm lint", "pnpm test"];
const E2E_GATE = "pnpm test:e2e";

// The outcome promises no new behaviour, so only the proof decides.
const criterionWith = (proof: string) => `Nothing else breaks — Proof: ${proof}`;
const gatesOf = (proof: string, gates: string[]) => {
  const found = { proving: gateCommandsProving(criterionWith(proof), gates), alongside: gatesAskedAlongside(criterionWith(proof), gates) };
  console.log(`${proof} | gates: ${gates.join(", ")} → ${JSON.stringify(found)}`);
  return found;
};

describe("a proof that names another test suite", () => {
  it.each([
    "the whole test suite passes (`pnpm test:e2e`)",
    "toàn bộ bộ test pass (`pnpm test:e2e`)",
    "`pnpm test:integration`, the whole test suite passes",
    "`pnpm test:e2e`",
    "the whole test suite passes: pnpm run test:e2e",
    "chạy `npm run test:integration`, toàn bộ bộ test pass",
  ])("is not matched to the pnpm test gate: %s", (proof) => {
    expect(gatesOf(proof, GATES)).toEqual({ proving: [], alongside: [] });
  });

  it.each(["`pnpm test:e2e`", "`pnpm run test:e2e` passes", "the whole test suite passes (`pnpm test:e2e`)", "toàn bộ bộ test pass (`pnpm test:e2e`)"])("is matched to that very script when it is a gate: %s", (proof) => {
    expect(gatesOf(proof, [...GATES, E2E_GATE])).toEqual({ proving: [E2E_GATE], alongside: [] });
  });

  it.each(["`pnpm test:integration`", "the whole test suite passes (`pnpm test:integration`)"])("is not matched to the gate of a third suite: %s", (proof) => {
    expect(gatesOf(proof, [...GATES, E2E_GATE])).toEqual({ proving: [], alongside: [] });
  });

  it("keeps a gate the proof names itself, next to the other suite", () => {
    expect(gatesOf("`pnpm lint` and the whole test suite (`pnpm test:e2e`)", GATES)).toEqual({ proving: [], alongside: ["pnpm lint"] });
  });

  it.each(["the whole test suite passes (`npx vitest run`)", "the whole test suite passes"])("still matches the whole suite with no other suite named: %s", (proof) => {
    expect(gatesOf(proof, GATES)).toEqual({ proving: ["pnpm test"], alongside: [] });
  });

  it("still matches the whole suite to a test gate that has a suffix of its own", () => {
    expect(gatesOf("the whole test suite passes", ["pnpm test:unit"])).toEqual({ proving: ["pnpm test:unit"], alongside: [] });
  });
});
