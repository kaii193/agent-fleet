import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

function everyOrderOf(items: readonly string[]): string[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) => everyOrderOf(items.toSpliced(index, 1)).map((rest) => [item, ...rest]));
}

function areGroupedTogether(todos: readonly string[], left: string, right: string): boolean {
  return groupSetupTodos(todos).some((group) => group.includes(todos.indexOf(left)) && group.includes(todos.indexOf(right)));
}

describe("groupSetupTodos keeps different works apart", () => {
  it("counts two refunds of different orders as two works", () => {
    expect(groupSetupTodos(["Hoàn tiền đơn hàng 10000001", "Hoàn tiền đơn hàng 10000002"])).toEqual([[0], [1]]);
  });

  const web = "Thêm MAP_API_KEY vào apps/web/.env";
  const api = "Thêm MAP_API_KEY vào apps/api/.env";
  it.each(everyOrderOf(["Thêm MAP_API_KEY vào .env", web, api]))("never groups the web and the api key: %s | %s | %s", (...todos) => {
    expect(areGroupedTogether(todos, web, api)).toBe(false);
    expect(groupSetupTodos(todos).length).toBeGreaterThan(1);
  });

  const staging = "Khởi động lại server staging";
  const production = "Khởi động lại server production";
  it.each(everyOrderOf(["Khởi động lại server", staging, production]))("never groups staging and production: %s | %s | %s", (...todos) => {
    expect(areGroupedTogether(todos, staging, production)).toBe(false);
    expect(groupSetupTodos(todos).length).toBeGreaterThan(1);
  });
});

describe("groupSetupTodos counts the same work once", () => {
  it.each([
    ["written twice", "Hoàn tiền đơn hàng 10000001", "Hoàn tiền đơn hàng 10000001"],
    ["written in other words", "Thêm khoá `MAP_API_KEY` vào `apps/web/.env` của server staging", "**Điền khóa MAP_API_KEY** vào .env trên server staging"],
    ["written with another task id", "Thêm khoá MAP_API_KEY vào server staging (task 0877daed)", "Thêm khoá MAP_API_KEY vào server staging (task cce6bc01)"],
  ])("when it is %s", (_name, first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0, 1]]);
  });
});
