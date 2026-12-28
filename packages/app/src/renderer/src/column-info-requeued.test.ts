import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, groupKeyOf } from "./board-groups";
import { makeTask, SAMPLE_NOW } from "./sample-task";

const waiting = BOARD_COLUMNS.find((column) => column.key === "waiting");

describe("the Waiting explanation for a task queued again in the middle of its work", () => {
  it("belongs to the column that shows the task, under Queued", () => {
    const task = makeTask({ stage: "backlog", devRunIds: ["run-1"] });
    const group = groupKeyOf(task, { tasksById: new Map([[task.id, task]]), now: SAMPLE_NOW, rescuerActs: true });

    expect(group).toBe("queued");
    expect(waiting?.groups.map(({ key }) => key)).toContain(group);
  });

  it.each(["không chạy", "chưa bắt đầu", "chờ để làm tiếp"])("says of its tasks: %s", (expected) => {
    expect(waiting?.info.meaning).toContain(expected);
  });

  it("no longer says that none of its tasks has started", () => {
    expect(JSON.stringify(waiting)).not.toContain("Những task chưa bắt đầu chạy.");
  });
});
