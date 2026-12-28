import type { Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, groupKeyOf } from "./board-groups";
import { makeClosure, makeTask, SAMPLE_NOW } from "./sample-task";

const waiting = BOARD_COLUMNS.find((column) => column.key === "waiting");
const queued = waiting?.groups.find((group) => group.key === "queued");

describe("the Waiting explanation for a task whose dependency will never be done", () => {
  const dependencies: [string, Partial<Task>][] = [
    ["rejected", { stage: "rejected" }],
    ["closed without being done", { stage: "not-needed", closure: makeClosure({ kind: "pull-request-closed" }) }],
  ];

  it.each(dependencies)("covers a task waiting for one that was %s, under Queued", (_name, overrides) => {
    const dependency = makeTask({ id: "dependency", ...overrides });
    const task = makeTask({ stage: "backlog", dependsOn: [dependency.id] });
    const tasksById = new Map([task, dependency].map((entry) => [entry.id, entry]));

    expect(groupKeyOf(task, { tasksById, now: SAMPLE_NOW, rescuerActs: true })).toBe("queued");
  });

  it.each(["bị từ chối", "đã đóng", "không tự chạy", "mở task đang chờ"])("says under Queued: %s", (expected) => {
    expect(queued?.info).toContain(expected);
  });

  it("no longer says that no task there needs a decision", () => {
    expect(JSON.stringify(waiting)).not.toContain("chưa có task nào ở đây cần bạn quyết");
  });
});
