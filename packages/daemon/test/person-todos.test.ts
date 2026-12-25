import { mergePersonTodos, openSetupTodos, personTodoText, readPersonTodo } from "@agent-fleet/shared";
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
    ["[before-merge] **Thêm khoá MAP_API_KEY** vào .env", "before-merge", true, "Thêm khoá MAP_API_KEY vào .env"],
    ["[before-merge] **Thêm khoá MAP_API_KEY**", "before-merge", true, "Thêm khoá MAP_API_KEY"],
    ["**[before-merge] Thêm khoá** vào .env", "before-merge", true, "Thêm khoá vào .env"],
    ["**[before-merge]** **Thêm khoá** vào **.env**.", "before-merge", true, "Thêm khoá vào .env."],
    ["**[note]:** Đã đổi tên cột", "note", true, "Đã đổi tên cột"],
    ["**Thêm khoá** vào server", "before-merge", false, "Thêm khoá vào server"],
    ["[note] **/*.ts và src/**/*.tsx đã đổi", "note", true, "**/*.ts và src/**/*.tsx đã đổi"],
    ["[note] Đặt 2**3 và 4**5", "note", true, "Đặt 2**3 và 4**5"],
  ])("reads %s", (raw, kind, isLabelled, text) => {
    expect(readPersonTodo(raw)).toEqual({ kind, isLabelled, text });
  });

  it.each([
    ['Thêm "**MAP_KEY**" vào .env', 'Thêm "MAP_KEY" vào .env'],
    ["Thêm “**MAP_KEY**” vào .env", "Thêm “MAP_KEY” vào .env"],
    ["Bật **A**/**B** trên staging", "Bật A/B trên staging"],
    ["Đặt MAP_KEY=**abc** ở staging", "Đặt MAP_KEY=abc ở staging"],
    ["**Đổi `src/**/*.ts`** trên server", "Đổi `src/**/*.ts` trên server"],
    ["**Đổi src/**/*.ts** trên server", "Đổi src/**/*.ts trên server"],
    ["Sửa **`**/*.ts`** và **.env**", "Sửa `**/*.ts` và .env"],
    ["Sửa **/etc/hosts** trên server", "Sửa /etc/hosts trên server"],
    ["**Xoá dist/** và **thêm khoá**", "Xoá dist/ và thêm khoá"],
    ["**Tính 2**n** lần", "Tính 2**n lần"],
    ["**Thêm**khoá vào **.env**", "Thêmkhoá vào .env"],
    ["***Gấp*** thêm **khoá *MAP***", "Gấp thêm khoá *MAP*"],
  ])("removes the bold markers of %s", (content, text) => {
    expect(personTodoText(`[before-merge] ${content}`)).toBe(text);
    expect(personTodoText(content)).toBe(text);
  });

  it.each(["Đổi src/**/*.tsx và **/*.ts", "Xoá src/** và lib/**", "Đổi src/**.ts và lib/**.ts", "Đặt 2**3 và 4**5", "Gọi f(**a, **b)", "Sửa `**kwargs**`"])("keeps the stars of %s", (content) => {
    expect(personTodoText(`[before-merge] ${content}`)).toBe(content);
  });

  it("reads the same kind whether or not the words about merging are bold", () => {
    expect(readPersonTodo("Đăng nhập lại sau khi **merge**").kind).toBe("after-merge");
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

  it.each([
    ["[before-merge] **Thêm khoá MAP_API_KEY** vào .env", "Thêm khoá MAP_API_KEY vào .env"],
    ['[before-merge] Thêm "**MAP_KEY**" vào .env', 'Thêm "MAP_KEY" vào .env'],
    ["[before-merge] Bật **A**/**B** trên staging", "Bật A/B trên staging"],
    ["[before-merge] **Đổi `src/**/*.ts`** trên server", "Đổi `src/**/*.ts` trên server"],
  ])("shows %s without its bold markers and still lets a person confirm it", (written, shown) => {
    const boldBody = `## Cần người làm trước khi merge\n\n- [ ] ${written}\n`;
    const [open = ""] = openSetupTodos(openBoxesOf(boldBody), []);

    const { body: ticked, missing } = tickBoxes(boldBody, [open]);

    console.log(`written: ${written}\nshown: ${personTodoText(open)}\nafter confirming: ${ticked.trim().split("\n").at(-1)}`);
    expect(personTodoText(open)).toBe(shown);
    expect(missing).toEqual([]);
    expect(openBoxesOf(ticked)).toEqual([]);
    expect(mergePersonTodos([written], [])).toEqual([`[before-merge] ${shown}`]);
  });

  it("ticks an item in every section for a person when both list it", () => {
    const twice = "## Manual checks\n- [ ] Thêm khoá\n\n## Cần người làm\n* [ ] Thêm khoá";

    expect(tickBoxes(twice, ["Thêm khoá"]).body).toBe(twice.replaceAll("[ ]", "[x]"));
  });

  it("names an item the description no longer has", () => {
    expect(tickBoxes(body, ["Không còn nữa"])).toEqual({ body, missing: ["Không còn nữa"] });
  });
});
