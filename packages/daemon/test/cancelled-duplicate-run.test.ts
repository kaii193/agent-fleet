import { describe, expect, it } from "vitest";
import { type CheckRollupEntry, failingCheckNamesOf, summarizeChecks } from "../src/task-sweep.ts";

const FIRST = "2026-12-29T07:33:16Z";
const LATER = "2026-12-29T07:34:17Z";
const check = (conclusion: string | null, given: Partial<CheckRollupEntry> = {}): CheckRollupEntry => ({ name: "Unit tests", workflowName: "CI", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt: LATER, ...given });
const CANCELLED = check("CANCELLED", { startedAt: FIRST });

describe("a check that GitHub cancelled because the workflow started twice for one commit", () => {
  it.each<[string, string | null, string]>([
    ["passed", "SUCCESS", "passing"],
    ["is at work", null, "pending"],
  ])("does not count once the later run of it %s", (_what, conclusion, expected) => {
    const rollup = [CANCELLED, check(conclusion)];

    expect(summarizeChecks(rollup)).toBe(expected);
    expect(failingCheckNamesOf(rollup)).toEqual([]);
  });

  it.each<[string, CheckRollupEntry[]]>([
    ["nothing ran again", [CANCELLED]],
    ["the later run failed", [CANCELLED, check("FAILURE")]],
    ["the later run was cancelled too", [CANCELLED, check("CANCELLED")]],
    ["only another check ran", [CANCELLED, check("SUCCESS", { name: "Lint" })]],
    ["only the same name in another workflow ran", [CANCELLED, check("SUCCESS", { workflowName: "Nightly" })]],
    ["the run that passed is older", [check("CANCELLED"), check("SUCCESS", { startedAt: FIRST })]],
    ["its times are not known", [check("CANCELLED", { startedAt: null }), check("SUCCESS", { startedAt: null })]],
  ])("still fails when %s", (_what, rollup) => {
    expect(summarizeChecks(rollup)).toBe("failing");
    expect(failingCheckNamesOf(rollup)).toContain("Unit tests");
  });
});
