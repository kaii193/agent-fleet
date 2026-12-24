import { mergePersonTodos, openSetupTodos, readPersonTodo } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { afterMergeTodosOf, openBoxesOf, tickBoxes } from "../src/person-todo-body.ts";

describe("readPersonTodo", () => {
  it.each([
    ["[before-merge] Thêm khoá, chạy sau khi deploy", "before-merge", true, "Thêm khoá, chạy sau khi deploy"],
    ["[ ] [After merge]: Đăng nhập lại", "after-merge", true, "Đăng nhập lại"],
    ["**[note]** Đã đổi tên cột", "note", true, "Đã đổi tên cột"],
    ["Sau khi merge: đăng nhập lại", "after-merge", false, "Sau khi merge: đăng nhập lại"],
    ["Thêm khoá vào server", "before-merge", false, "Thêm khoá vào server"],
    ["[before] Thêm khoá", "before-merge", false, "[before] Thêm khoá"],
  ])("reads %s", (raw, kind, isLabelled, text) => {
    expect(readPersonTodo(raw)).toEqual({ kind, isLabelled, text });
  });
});

describe("mergePersonTodos", () => {
  it("keeps one of the items that differ only by case, punctuation or spaces", () => {
    const merged = mergePersonTodos(["[before-merge] Thêm khoá MAP_KEY vào server."], ["[before-merge] thêm  khoá `MAP_KEY` vào server", "[note] Khác hẳn"]);

    expect(merged).toEqual(["[before-merge] Thêm khoá MAP_KEY vào server.", "[note] Khác hẳn"]);
  });

  it.each([
    ["[note] Mở cổng 8443", "[before-merge] Mở cổng 8443"],
    ["[after-merge] Mở cổng 8443", "[before-merge] Mở cổng 8443"],
    ["Mở cổng 8443", "[before-merge] Mở cổng 8443"],
    ["[note] Mở cổng 8443", "[after-merge] Mở cổng 8443"],
  ])("keeps the kind that blocks most when %s meets %s", (weaker, stronger) => {
    expect(mergePersonTodos([weaker], [stronger])).toEqual([stronger]);
    expect(mergePersonTodos([stronger], [weaker])).toEqual([stronger]);
  });

  it("keeps items whose numbers differ by a minus sign", () => {
    expect(mergePersonTodos(["Đặt mức 5"], ["Đặt mức -5"])).toHaveLength(2);
  });
});

describe("openSetupTodos", () => {
  it("lets a reviewing agent clear an unlabelled item but never a labelled one", () => {
    const checks = ["[before-merge] Thêm khoá", "Kiểm tra màn hình", "[after-merge] Đăng nhập"];

    expect(openSetupTodos(checks, checks)).toEqual(["[before-merge] Thêm khoá"]);
  });
});

describe("a pull request description", () => {
  const body = ["Mở đầu", "- [ ] [before-merge] Thêm khoá", "", "## Cần người làm trước khi merge", "", "- [ ] [before-merge] Thêm khoá", "- [ ] [before-merge] Mở cổng", "- [x] Đã xong", "### Nhóm con", "- [ ] Kiểm tra màn hình", "", "## Làm sau khi merge (không chặn merge)", "- [after-merge] Đăng nhập lại", "", "## Khác", "- [ ] Không liên quan", ""].join("\r\n");

  it("offers only the open boxes of the section for a person", () => {
    expect(openBoxesOf(body)).toEqual(["[before-merge] Thêm khoá", "[before-merge] Mở cổng", "Kiểm tra màn hình"]);
    expect(afterMergeTodosOf(body)).toEqual(["Đăng nhập lại"]);
  });

  it("ticks only the named box and keeps every other byte, line endings included", () => {
    const { body: ticked, missing } = tickBoxes(body, ["[before-merge] Mở cổng"]);

    expect(missing).toEqual([]);
    expect(ticked).toBe(body.replace("- [ ] [before-merge] Mở cổng", "- [x] [before-merge] Mở cổng"));
  });

  it("ticks an item in every section for a person when both list it", () => {
    const twice = "## Manual checks\n- [ ] Thêm khoá\n\n## Cần người làm\n* [ ] Thêm khoá";

    expect(tickBoxes(twice, ["Thêm khoá"]).body).toBe(twice.replaceAll("[ ]", "[x]"));
  });

  it("names an item the description no longer has", () => {
    expect(tickBoxes(body, ["Không còn nữa"])).toEqual({ body, missing: ["Không còn nữa"] });
  });
});
