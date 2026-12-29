import type { Task, TaskVerification } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { reasonsWithoutVerdictOf } from "../src/task-coordinator.ts";

const CRITERION = "Khách thấy tổng tiền — Proof: `pnpm test cart`";
const MEASURE = "node scripts/measure.mjs";
const FAILING = "Lệnh nghiệm thu của task chạy lần cuối không đạt";

const lastChecks = (passed: boolean, failures: string[]): TaskVerification => ({ passed, failures, path: "verification.md", at: "2026-12-29T00:00:00.000Z", repeats: 1 });
const stoppedTask = (verification: TaskVerification | null, acceptance = [MEASURE]): Task =>
  ({ description: "", criteria: [CRITERION], acceptance, reviewVerdict: "blocking", proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "pnpm test cart", detail: "" }], verification }) as unknown as Task;

describe("what still holds the merge once the old result of a task is dropped", () => {
  it.each([
    ["its acceptance command failed", [`shop: \`${MEASURE}\``]],
    ["its last checks failed and nothing says which", []],
  ])("is the last check when %s", (_what, failures) => {
    expect(reasonsWithoutVerdictOf(stoppedTask(lastChecks(false, failures))).map(({ text }) => text)).toEqual([FAILING]);
  });

  it.each([
    ["every check passed", lastChecks(true, [])],
    ["only a gate failed, which CI runs again", lastChecks(false, ["shop: `pnpm lint`"])],
  ])("is nothing when %s", (_what, verification) => {
    expect(reasonsWithoutVerdictOf(stoppedTask(verification))).toEqual([]);
  });

  it("is the acceptance command when it was replaced and has not run since", () => {
    expect(reasonsWithoutVerdictOf(stoppedTask(null)).map(({ text }) => text)).toEqual(["Lệnh nghiệm thu của task chưa được chạy"]);
  });

  it("is nothing when no check ran and the task has no acceptance command", () => {
    expect(reasonsWithoutVerdictOf(stoppedTask(null, []))).toEqual([]);
  });
});
