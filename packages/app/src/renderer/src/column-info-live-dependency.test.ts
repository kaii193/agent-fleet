import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, groupKeyOf } from "./board-groups";
import { makeTask, SAMPLE_NOW } from "./sample-task";

const waiting = BOARD_COLUMNS.find((column) => column.key === "waiting");
const waitingTexts = waiting ? [waiting.info.meaning, waiting.info.action, ...waiting.groups.map((group) => group.info)] : [];

describe("the Waiting explanation for a task whose dependency can still be done", () => {
  it("covers a task waiting for one that is being worked on, under Queued", () => {
    const dependency = makeTask({ id: "dependency", stage: "developing" });
    const task = makeTask({ stage: "backlog", dependsOn: [dependency.id] });
    const tasksById = new Map([task, dependency].map((entry) => [entry.id, entry]));
    const key = groupKeyOf(task, { tasksById, now: SAMPLE_NOW, rescuerActs: true });
    const group = waiting?.groups.find((entry) => entry.key === key);

    expect(key).toBe("queued");
    expect(group?.info).toContain("chờ task khác");
    expect(group?.info).toContain("tới lượt thì tự chạy");
  });

  it("says nowhere in Waiting that a rejected or closed task is waited for there", () => {
    expect(waitingTexts).toHaveLength(4);
    expect(waitingTexts.filter((text) => /từ chối|đóng/i.test(text))).toEqual([]);
  });

  it("points to no exception in what the user has to do", () => {
    expect(waiting?.info.action).toContain("Bạn không cần làm gì");
    expect(waiting?.info.action).not.toContain("trừ những trường hợp");
  });
});
