import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

const TASK = "0877daed-9635-45a5-bfa8-3d8318f9cfc4";
const OTHER_TASK = "5b1f0c2e-7d34-4c8a-9e61-2f0a7b9d4e13";

describe("groupSetupTodos counts works apart that differ only by an id or a symbol", () => {
  it.each([
    ["Revert commit cce6bc0 trên server staging", "Revert commit d5e1a22 trên server staging"],
    [`Xoá tài khoản ${TASK}`, `Xoá tài khoản ${OTHER_TASK}`],
    ["Cài C++", "Cài C#"],
    ["Cài C", "Cài C++"],
    [`Revert commit cce6bc0 (task ${TASK})`, `Revert commit d5e1a22 (task ${TASK})`],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0], [1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0], [1]]);
  });
});

describe("groupSetupTodos counts the same work once when only the task mention or the punctuation differs", () => {
  const work = "Thêm khoá MAP_API_KEY vào server staging";
  it.each([
    [`${work} (task cce6bc01)`, `${work} (task 0877daed)`],
    [`${work} (task \`${TASK}\`)`, `${work} (task ${OTHER_TASK})`],
    [`${work} (task: ${TASK})`, work],
    [`${work} (task ${TASK} và ${OTHER_TASK})`, `${work} (task ${TASK})`],
    [`${work} (tasks ${TASK}, ${OTHER_TASK})`, work],
    [`Revert commit cce6bc0 (task ${TASK})`, `Revert commit cce6bc0 (task ${OTHER_TASK})`],
    ["Cài C++.", "Cài C++"],
    ["Khởi động lại server + web", "Khởi động lại server, web"],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0, 1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0, 1]]);
  });
});
