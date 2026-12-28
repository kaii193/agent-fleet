import { describe, expect, it } from "vitest";
import { gateCommandsProving, leavesNamedCheckUncovered } from "../src/fleet-run-criteria.ts";

const ALL_TESTS_PASS = "All tests pass — Proof: `pnpm test`";

describe("\"All tests pass\" proven by the test gate", () => {
  it.each([
    [["pnpm test", "pnpm typecheck", "pnpm lint", "pnpm build"], ["pnpm test"], false],
    [["pnpm test", "node --test"], [], true],
    [["pnpm test", "make check"], [], true],
  ])("with the gates %j is judged from %j and left uncovered: %s", (gates, judged, isUncovered) => {
    const found = { judged: gateCommandsProving(ALL_TESTS_PASS, gates), isUncovered: leavesNamedCheckUncovered(ALL_TESTS_PASS, gates) };
    console.log(`gates: ${gates.join(", ")} → judged from ${JSON.stringify(found.judged)}, uncovered: ${found.isUncovered}`);
    expect(found).toEqual({ judged, isUncovered });
  });
});
