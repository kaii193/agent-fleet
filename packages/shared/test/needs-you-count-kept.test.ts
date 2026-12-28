import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

const TASK = "0877daed-9635-45a5-bfa8-3d8318f9cfc4";
const OTHER_TASK = "5b1f0c2e-7d34-4c8a-9e61-2f0a7b9d4e13";

describe("groupSetupTodos still counts works apart that differ by an id or a symbol", () => {
  it.each([
    ["Revert commit cce6bc0", "Revert commit d5e1a22"],
    [`Xoá tài khoản ${TASK}`, `Xoá tài khoản ${OTHER_TASK}`],
    ["Cài C++", "Cài C#"],
    ["Theo task 0877daed, 10000001 cần hoàn tiền", "Theo task 0877daed, 10000002 cần hoàn tiền"],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0], [1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0], [1]]);
  });
});

describe("groupSetupTodos still counts the same work once when only the task mention differs", () => {
  const work = "Mở cổng 8443";
  it.each([
    `${work} (task ${TASK})`,
    `${work} (task ${TASK}, ${OTHER_TASK})`,
    `${work} (task ${TASK} & ${OTHER_TASK})`,
    `${work} (task ${TASK} và ${OTHER_TASK})`,
    `${work} (task ${TASK} and ${OTHER_TASK})`,
    `${work} (task 0877daed, cce6bc01)`,
  ])("%s", (mentioned) => {
    expect(groupSetupTodos([work, mentioned])).toEqual([[0, 1]]);
    expect(groupSetupTodos([mentioned, work])).toEqual([[0, 1]]);
  });
});
