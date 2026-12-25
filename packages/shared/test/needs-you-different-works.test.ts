import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

describe("groupSetupTodos counts different works apart", () => {
  it.each([
    ["Chuyển dữ liệu từ staging sang production", "Chuyển dữ liệu từ production sang staging"],
    ["Tạo tài khoản admin", "Tạo tài khoản admin Google"],
    ["Deploy web", "Deploy web admin"],
    ["Xoá bảng orders", "Xoá bảng orders backup"],
    ["Mở khoá tài khoản admin", "Mở tài khoản admin"],
    ["Cập nhật giá sản phẩm", "Cập nhật sản phẩm"],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0], [1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0], [1]]);
  });
});

describe("groupSetupTodos counts the same work with other filler words once", () => {
  it.each([
    ["Tạo tài khoản admin cho web", "Hãy tạo một tài khoản admin trên web"],
    ["Thêm khoá `MAP_API_KEY` vào `apps/web/.env` của server staging", "Thêm MAP_API_KEY vào file `.env` của server staging (task 0877daed-9635-45a5-bfa8-3d8318f9cfc4)"],
    ["Thêm giá trị biến MAP_API_KEY vào .env", "Điền MAP_API_KEY vào tệp .env"],
    ["Set the MAP_API_KEY key in the .env file", "Add MAP_API_KEY to .env"],
  ])("%s | %s", (first, second) => {
    expect(groupSetupTodos([first, second])).toEqual([[0, 1]]);
    expect(groupSetupTodos([second, first])).toEqual([[0, 1]]);
  });
});
