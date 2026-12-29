import { fixTaskStandingOf, type Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { groupTasks } from "./board-groups";
import { makeTask, SAMPLE_NOW } from "./sample-task";

function groupsOf(tasks: readonly Task[]): Record<string, string[]> {
  const groups = groupTasks(tasks, { tasksById: new Map(tasks.map((task) => [task.id, task])), now: SAMPLE_NOW, rescuerActs: true });
  return Object.fromEntries([...groups].map(([group, members]) => [group, members.map((task) => task.id)]));
}

describe("what stays as it was", () => {
  it.each(["stalled", "budget"] as const)("keeps a final stop with its reason among the tasks the agents are stuck on: %s", (stopKind) => {
    const groups = groupsOf([makeTask({ id: "task", stage: "failed", stopKind, needsPerson: "Các vòng gần nhất không tiến thêm.", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] })]);
    console.log(`Final stop ${stopKind}:`, JSON.stringify(groups));

    expect(groups).toEqual({ "agents-stuck": ["task"] });
  });

  // A part is put away once its whole feature is done.
  it.each([
    { stage: "backlog", group: "queued" },
    { stage: "developing", group: "developing" },
    { stage: "done", group: "archived" },
  ] as const)("gives a $stage feature no card of its own, and its part the group $group", ({ stage, group }) => {
    const groups = groupsOf([makeTask({ id: "feature", integrationBranch: "feat/all", stage }), makeTask({ id: "part", parentId: "feature", stage })]);
    console.log(`Feature and its part, both ${stage}:`, JSON.stringify(groups));

    expect(groups).toEqual({ [group]: ["part"] });
  });

  it("keeps the reason of a fix task an agent found not needed", () => {
    const task = makeTask({ id: "12345678-9", stage: "not-needed" });
    const { stop } = fixTaskStandingOf({ taskId: task.id, task, rescuerActs: true });
    console.log(`Not needed, by the agent: ${stop}`);

    expect(stop).toBe("Không agent nào đang sửa; task sửa 12345678 đã dừng: agent kết luận không có gì phải sửa");
  });
});
