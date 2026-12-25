import { describe, expect, it } from "vitest";
import { cardTitleOf } from "../src/needs-you-card.ts";

describe("cardTitleOf", () => {
  it.each(["Gọi lại số 0901234567", "Sửa đơn hàng 10000001", "Hỗ trợ ngày kiểu dd/mm/yyyy", "Sửa nút Edit/Delete/Copy", "Nâng cấp .NET/Java", "Hỗ trợ .NET/C# mới", "Nâng cấp .net/java", "Nhận ảnh .jpg/png/webp", "Mua tên miền .com/vn", "Tách client/server", "Sửa components/hooks"])("keeps the real words of %s", (title) => {
    expect(cardTitleOf(title)).toBe(title);
  });

  it.each([
    ["Sửa lỗi 0877daed", "Sửa lỗi"],
    ["Sửa cce6bc0 nhé", "Sửa nhé"],
    ["Sửa lỗi 0877daed-9635-45a5-bfa8-3d8318f9cfc4", "Sửa lỗi"],
    ["Sửa lỗi 02d4adf1b2c3d4e5f60718293a4b5c6d7e8f9012", "Sửa lỗi"],
  ])("removes the id of %s", (title, expected) => {
    expect(cardTitleOf(title)).toBe(expected);
  });

  it.each(["packages/shop", "apps/web/src/cart", "shop/src/cart", "/etc/nginx", "~/data/x", "./build/x", ".claude/skills/x", ".github/workflows", "components/ui/button", String.raw`C:\data\x`, String.raw`shop\cart`])("shortens the folder %s", (path) => {
    expect(cardTitleOf(`Dọn ${path}`)).toBe("Dọn (thư mục)");
  });
});
