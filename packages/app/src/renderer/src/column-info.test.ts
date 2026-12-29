import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, type ColumnKey } from "./board-groups";
import { placePanel } from "./components/ColumnInfo";

const VIETNAMESE_LETTER = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i;

const SENTENCES: [string, string][] = BOARD_COLUMNS.flatMap((column): [string, string][] => [
  [`${column.key} meaning`, column.info.meaning],
  [`${column.key} action`, column.info.action],
  ...column.groups.map((group): [string, string] => [`${column.key} / ${group.key}`, group.info]),
]);

describe("the explanations of the board", () => {
  it.each(SENTENCES)("explains %s in Vietnamese", (_place, sentence) => {
    expect(sentence.trim()).not.toBe("");
    expect(sentence).toMatch(VIETNAMESE_LETTER);
  });

  it("never uses the same sentence twice", () => {
    const sentences = SENTENCES.map(([, sentence]) => sentence.trim().toLowerCase());
    expect(sentences.filter((sentence, index) => sentences.indexOf(sentence) !== index)).toEqual([]);
  });

  const actions: [ColumnKey, string][] = [
    ["needs-you", "Cần bạn quyết hoặc làm"],
    ["agents-stuck", "Bạn không phải quyết gì"],
    ["waiting", "Bạn không cần làm gì"],
    ["working", "Bạn không cần làm gì"],
    ["finished", "Bạn không cần làm gì"],
  ];

  it.each(actions)("says in column %s: %s", (key, expected) => {
    expect(BOARD_COLUMNS.find((column) => column.key === key)?.info.action).toContain(expected);
  });

  it("checks the action of every column", () => {
    expect(actions.map(([key]) => key)).toEqual(BOARD_COLUMNS.map((column) => column.key));
  });
});

describe("placePanel", () => {
  const viewport = { width: 1000, height: 600 };
  const panel = { width: 340, height: 300 };
  const iconAt = (left: number, top: number) => ({ left, top, right: left + 20, bottom: top + 22 });

  it("opens right below the icon", () => {
    expect(placePanel(iconAt(100, 50), panel, viewport)).toEqual({ left: 100, top: 72 });
  });

  it("moves left when the icon is near the right edge", () => {
    expect(placePanel(iconAt(900, 50), panel, viewport)).toEqual({ left: 652, top: 72 });
  });

  it("opens above the icon when there is no room below", () => {
    expect(placePanel(iconAt(100, 500), panel, viewport)).toEqual({ left: 100, top: 200 });
  });

  it("opens beside the icon, never over it, when neither above nor below has room", () => {
    const tall = { width: 340, height: 500 };
    expect(placePanel(iconAt(100, 290), tall, viewport)).toEqual({ left: 120, top: 92 });
    expect(placePanel(iconAt(900, 290), tall, viewport)).toEqual({ left: 560, top: 92 });
  });

  it("stays inside a window too small for every side", () => {
    expect(placePanel(iconAt(200, 290), { width: 340, height: 584 }, { width: 420, height: 600 })).toEqual({ left: 72, top: 8 });
  });
});
