import type { Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, groupKeyOf } from "./board-groups";
import { makeClosure, makeTask, SAMPLE_NOW } from "./sample-task";

const waiting = BOARD_COLUMNS.find((column) => column.key === "waiting");
const needsYou = BOARD_COLUMNS.find((column) => column.key === "needs-you");
const decide = needsYou?.groups.find((group) => group.key === "decide");

describe("the Needs you explanation for a task whose dependency will never be done", () => {
  const dependencies: [string, Partial<Task>, string][] = [
    ["rejected", { stage: "rejected" }, "đã bị từ chối"],
    ["closed without being done", { stage: "not-needed", closure: makeClosure({ kind: "pull-request-closed" }) }, "đóng lại"],
  ];

  it.each(dependencies)("covers a task waiting for one that was %s, under Decide or approve", (_name, overrides, phrase) => {
    const dependency = makeTask({ id: "dependency", ...overrides });
    const task = makeTask({ stage: "backlog", dependsOn: [dependency.id] });
    const tasksById = new Map([task, dependency].map((entry) => [entry.id, entry]));
    const key = groupKeyOf(task, { tasksById, now: SAMPLE_NOW, rescuerActs: true });
    const group = needsYou?.groups.find((entry) => entry.key === key);

    expect(key).toBe("decide");
    expect(group?.info).toContain("khi task nó chờ");
    expect(group?.info).toContain(phrase);
  });

  it.each(["bị từ chối", "đóng lại", "quyết định làm gì tiếp"])("says under Decide or approve: %s", (expected) => {
    expect(decide?.info).toContain(expected);
  });

  it("says in Needs you to open each task", () => {
    expect(needsYou?.info.action).toContain("mở từng task");
  });

  it("no longer says in Waiting that no task there needs a decision", () => {
    expect(JSON.stringify(waiting)).not.toContain("chưa có task nào ở đây cần bạn quyết");
  });
});
