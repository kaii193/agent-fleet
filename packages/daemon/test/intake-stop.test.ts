import { describe, expect, it } from "vitest";
import { COMMAND_CANNOT_RUN_TEXT, probeFailureTextOf, runProbeStep, servicesNotReadyText, type ProbeStepFacts } from "../src/intake-stop.ts";

const failureOf = (facts: ProbeStepFacts) => runProbeStep(facts, () => Promise.reject(new Error("fatal: x"))).catch((error: unknown) => error);

describe("why a task stopped before any command ran", () => {
  it.each([
    [{ step: "fetch-branch", branch: "feat/cart" }, "không lấy được nhánh feat/cart từ GitHub"],
    [{ step: "make-worktree", branch: "abc" }, "không tạo được worktree"],
    [{ step: "merge-base", branch: "main" }, "không gộp được nhánh main vào nhánh của pull request"],
  ] as const)("names the step that failed, and what to do, for %j", async (facts, cause) => {
    const error = await failureOf(facts);
    const text = probeFailureTextOf(error);

    expect(text).toContain(cause);
    expect(text).toContain("Bạn cần");
    expect(text).not.toContain("không chạy được");
    expect((error as Error).message).toBe("fatal: x");
  });

  it("does not guess the cause of an error from another step", () => {
    expect(probeFailureTextOf(new Error("odd"))).toContain("gặp lỗi khi chuẩn bị chạy");
  });

  it("returns the result of a step that works", async () => {
    await expect(runProbeStep({ step: "merge-base", branch: "main" }, async () => 1)).resolves.toBe(1);
  });

  it("says what to do for a command that cannot run and for a service that is down", () => {
    for (const text of [COMMAND_CANNOT_RUN_TEXT, servicesNotReadyText("shop")]) expect(text).toContain("Bạn cần");
  });
});
