import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS } from "./board-groups";

const waiting = BOARD_COLUMNS.find((column) => column.key === "waiting");

describe("what the board explanations keep saying", () => {
  it("says in Waiting that the user has nothing to do", () => {
    expect(waiting?.info.action).toContain("Bạn không cần làm gì");
  });

  it("says under Queued that a normal task runs by itself at its turn", () => {
    expect(waiting?.groups.find((group) => group.key === "queued")?.info).toContain("tới lượt thì tự chạy");
  });

  it.each(BOARD_COLUMNS.map((column) => [column.title, column] as const))("explains the column %s and each of its groups", (_title, column) => {
    const texts = [column.info.meaning, column.info.action, ...column.groups.map((group) => group.info)];

    expect(texts.filter((text) => text.trim() === "")).toEqual([]);
  });
});
