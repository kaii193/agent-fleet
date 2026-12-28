import { describe, expect, it } from "vitest";
import { cardLinesOf, MAX_CARD_LINES, type Task } from "@agent-fleet/shared";
import { attentionItemsOf } from "./attention";
import { groupKeyOf, type BoardContext } from "./board-groups";
import { missingCardNoteOf, needsYouCardOf } from "./needs-you-card";
import { makeClosure, makeLanding, makeTask, SAMPLE_NOW } from "./sample-task";
import { currentActivityOf, personActionOf } from "./task-detail-model";

const NAME = "Thêm giỏ hàng";
const LONG_NAME = "Thêm trang thống kê doanh thu theo từng cửa hàng, từng ngày và từng nhân viên bán hàng trong cả năm";
const TODO = "Sửa phụ thuộc hoặc xoá task này.";
const WAITING_STAGES = [
  ["backlog", "queued"],
  ["on-hold", "on-hold"],
] as const;

const dependency = (overrides: Partial<Task>): Task => makeTask({ id: "earlier", title: NAME, ...overrides });
const REJECTED = dependency({ stage: "rejected" });
const CLOSED = dependency({ stage: "not-needed", closure: makeClosure({ kind: "pull-request-closed" }) });

function waitingFor(stage: Task["stage"], dependencies: readonly Task[], overrides: Partial<Task> = {}) {
  const task = makeTask({ id: "waiting", title: "Gửi hoá đơn", stage, isChecked: true, dependsOn: dependencies.map(({ id }) => id), ...overrides });
  const board: BoardContext = { tasksById: new Map([...dependencies, task].map((entry) => [entry.id, entry])), now: SAMPLE_NOW, rescuerActs: true };
  return { task, board, group: groupKeyOf(task, board), card: needsYouCardOf(task, board), items: attentionItemsOf([task], board), action: personActionOf(task, board) };
}

describe.each(WAITING_STAGES)("a %s task that waits for a task that will never finish", (stage, ownGroup) => {
  it.each([
    ["was rejected", REJECTED, "đã bị từ chối"],
    ["was closed with its pull request", CLOSED, "đã bị đóng"],
    ["was closed because the pull request it fixed was merged", dependency({ stage: "not-needed", closure: makeClosure({ kind: "pull-request-merged" }) }), "đã bị đóng"],
    ["was closed without a record", dependency({ stage: "not-needed" }), "đã bị đóng"],
  ])("needs you when the earlier task %s", (_case, earlier, reason) => {
    const { task, board, group, card, items, action } = waitingFor(stage, [earlier]);

    expect(group).toBe("decide");
    expect(card).toEqual({ what: `Chờ “${NAME}” ${reason}.`, todo: TODO, note: null });
    expect(card && missingCardNoteOf(task, card)).toBeNull();
    expect(items).toEqual([expect.objectContaining({ taskId: "waiting", action })]);
    expect(action).toContain(`“${NAME}” ${reason}`);
    expect(currentActivityOf(task, board, [NAME])).toBeNull();
  });

  it("goes back to its own group when the dependency is removed", () => {
    const { board } = waitingFor(stage, [REJECTED]);
    const edited = makeTask({ id: "waiting", stage, dependsOn: [] });

    expect(groupKeyOf(edited, board)).toBe(ownGroup);
    expect(attentionItemsOf([edited], board)).toEqual([]);
    expect(needsYouCardOf(edited, board)).toBeNull();
  });
});

describe.each(WAITING_STAGES)("a %s task that waits for any other task", (stage, ownGroup) => {
  it.each([
    ["is being developed", dependency({ stage: "developing" })],
    ["is on hold", dependency({ stage: "on-hold" })],
    ["is stopped", dependency({ stage: "failed" })],
    ["is done and merged", dependency({ stage: "done", landings: [makeLanding("merged")] })],
    ["is done with an open pull request", dependency({ stage: "done", landings: [makeLanding("open")] })],
    ["was done elsewhere", dependency({ stage: "not-needed", closure: makeClosure({ kind: "done-elsewhere" }) })],
  ])("stays in Waiting when the earlier task %s", (_case, earlier) => {
    const { group, card, items } = waitingFor(stage, [earlier]);

    expect({ group, card, items }).toEqual({ group: ownGroup, card: null, items: [] });
  });

  it("stays in Waiting when the earlier task no longer exists", () => {
    const { group, card, items } = waitingFor(stage, [], { dependsOn: ["gone"] });

    expect({ group, card, items }).toEqual({ group: ownGroup, card: null, items: [] });
  });
});

describe("a task that waits for several tasks", () => {
  it("needs you as soon as one of them will never finish", () => {
    const { group, card } = waitingFor("backlog", [dependency({ id: "running", title: "Đang làm", stage: "developing" }), REJECTED]);

    expect(group).toBe("decide");
    expect(card?.what).toBe(`Chờ “${NAME}” đã bị từ chối.`);
  });

  it("names the first on the card, and every one with its reason in the detail", () => {
    const { card, action } = waitingFor("backlog", [REJECTED, { ...CLOSED, id: "second", title: LONG_NAME }]);

    expect(card?.what).toBe(`Chờ “${NAME}” đã bị từ chối và 1 task khác.`);
    expect(action).toContain(`“${NAME}” đã bị từ chối, “${LONG_NAME}” đã bị đóng`);
    expect(action).toContain("update_task");
    expect(action).not.toMatch(/After|finished/);
  });
});

describe("the name on the card", () => {
  it.each([
    ["a long Vietnamese title", LONG_NAME, "Thêm trang"],
    ["a long English title", "Add the monthly revenue report for every shop and send it by email to the owner", "Add the"],
    ["a title without a space", "W".repeat(80), "WWW"],
  ])("keeps the start of %s and fits the card", (_case, title, start) => {
    const { card } = waitingFor("backlog", [{ ...REJECTED, title }]);

    expect(card?.what.startsWith(`Chờ “${start}`)).toBe(true);
    expect(card?.what.endsWith("…” đã bị từ chối.")).toBe(true);
    expect(card && cardLinesOf(card)).toBeLessThanOrEqual(MAX_CARD_LINES);
  });

  it("keeps a short English title whole", () => {
    expect(waitingFor("backlog", [{ ...REJECTED, title: "Add the cart" }]).card?.what).toBe("Chờ “Add the cart” đã bị từ chối.");
  });
});

it("leaves a task that is being checked in Queued", () => {
  expect(waitingFor("checking", [REJECTED]).group).toBe("queued");
});
