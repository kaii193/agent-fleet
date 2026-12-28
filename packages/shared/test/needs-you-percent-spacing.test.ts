import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

describe("groupSetupTodos reads a percentage the same with or without a space", () => {
  it("counts 10% and 10 % as one work", () => {
    expect(groupSetupTodos(["Giảm giá 10%", "Giảm giá 10 %"])).toEqual([[0, 1]]);
    expect(groupSetupTodos(["Giảm giá 10 %", "Giảm giá 10%"])).toEqual([[0, 1]]);
  });

  it("counts 10% and 20% as two works", () => {
    expect(groupSetupTodos(["Giảm giá 10%", "Giảm giá 20%"])).toEqual([[0], [1]]);
    expect(groupSetupTodos(["Giảm giá 20%", "Giảm giá 10%"])).toEqual([[0], [1]]);
  });
});
