import { describe, expect, it } from "vitest";
import { gateCommandsProving, leavesNamedCheckUncovered } from "../src/fleet-run-criteria.ts";

const ALL_TESTS_PASS = "All tests pass — Proof: `pnpm test`";

describe("\"All tests pass\" next to a gate that only lints or checks types", () => {
  it.each([
    "oxlint",
    "pnpm exec oxlint --deny-warnings packages",
    "pnpm exec stylelint src",
    "pnpm type-check",
    "pnpm check-types",
    "pnpm exec tsgo",
  ])("is judged from the test gate: %s", (gate) => {
    const gates = ["pnpm test", gate];
    const judged = gateCommandsProving(ALL_TESTS_PASS, gates);
    const isUncovered = leavesNamedCheckUncovered(ALL_TESTS_PASS, gates);
    console.log(`gates: ${gates.join(", ")} → judged from ${JSON.stringify(judged)}, uncovered: ${isUncovered}`);
    expect(judged).toEqual(["pnpm test"]);
    expect(isUncovered).toBe(false);
  });
});

describe("a gate in one of these spellings", () => {
  it.each([
    ["Lint is clean", "oxlint"],
    ["Lint is clean", "pnpm exec stylelint src"],
    ["Typecheck is clean", "pnpm type-check"],
    ["Typecheck is clean", "pnpm check-types"],
    ["Typecheck is clean", "pnpm exec tsgo"],
  ])("proves \"%s\": %s", (outcome, gate) => {
    expect(gateCommandsProving(`${outcome} — Proof: \`${gate}\``, ["pnpm test", gate])).toEqual([gate]);
  });
});
