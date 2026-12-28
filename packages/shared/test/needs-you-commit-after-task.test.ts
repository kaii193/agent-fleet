import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

const TASK = "0877daed-9635-45a5-bfa8-3d8318f9cfc4";
const OTHER_TASK = "5b1f0c2e-7d34-4c8a-9e61-2f0a7b9d4e13";

describe("groupSetupTodos counts works apart that differ only by the commit after a task mention", () => {
  it.each([
    [`Theo task ${TASK}, cce6bc0 cần revert`, `Theo task ${TASK}, d5e1a22 cần revert`],
    [`Theo task ${TASK}, ${OTHER_TASK}, cce6bc0 cần revert`, `Theo task ${TASK}, ${OTHER_TASK}, d5e1a22 cần revert`],
    ["Theo task 0877daed, cce6bc0 cần revert", "Theo task 0877daed, d5e1a22 cần revert"],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0], [1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0], [1]]);
  });
});
