import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskCardNote } from "@agent-fleet/shared";
import { describe, expect, it, vi } from "vitest";
import { readCardReply, type CardSummarizer, type CardSummary } from "../src/plain-summary.ts";
import { createRequestHandlers, InvalidParamsError } from "../src/request-handlers.ts";
import { StateStore } from "../src/state-store.ts";
import { createFleetIn, createStateWithTasks, settle, WAIT } from "./fixtures/fleet.ts";

const SETUP: TaskCardNote = { kind: "setup", items: ["Thêm MAP_API_KEY", "Mở cổng 8443"] };
const SUMMARY: CardSummary = { what: "Server còn thiếu hai thứ.", todo: "Thêm khoá MAP_API_KEY.", groups: [[0], [1]] };
const replyWith = (reply: object) => `Đây là kết quả: ${JSON.stringify(reply)}`;

async function fleetWith(summarizeCard: CardSummarizer) {
  const root = await mkdtemp(join(tmpdir(), "agent-fleet-card-"));
  const repoPath = join(root, "shop");
  await mkdir(repoPath);
  await writeFile(join(repoPath, ".env"), "MAP_API_KEY=very-secret-value\n");
  const state = await createStateWithTasks(root, [{ stage: "failed", needsPerson: "Choose" }]);
  const reportError = vi.fn();
  const fleet = await createFleetIn(root, { summarizeCard, reportError, store: { load: async () => ({ ...state, projects: [{ id: "p1", name: "shop", repoPath }] }), save: async () => undefined } });
  const task = () => fleet.orchestrator.listTasks()[0]!;
  const ask = async (note: TaskCardNote) => {
    fleet.orchestrator.summarizeTaskCard(task().id, note);
    await settle();
    await settle();
  };
  return { ...fleet, task, ask, reportError };
}

describe("readCardReply", () => {
  it("reads the sentences and the zero-based groups", () => {
    expect(readCardReply(replyWith({ ...SUMMARY, groups: [[2], [1]] }), SETUP)).toEqual({ summary: SUMMARY });
  });

  it.each([
    ["no JSON", "Tôi không biết."],
    ["a missing item", replyWith({ ...SUMMARY, groups: [[1]] })],
    ["a file name", replyWith({ ...SUMMARY, groups: [[1], [2]], todo: "Sửa cart.ts." })],
    ["a first work too long to stand after the count", replyWith({ what: "Thiếu.", todo: "Thêm khoá MAP_API_KEY rồi khởi động lại dịch vụ bản đồ.", groups: [[1], [2]] })],
  ])("refuses %s", (_name, reply) => {
    expect(readCardReply(reply, SETUP)).toHaveProperty("refusal");
  });

  it("needs no groups for a card that is not about setup", () => {
    expect(readCardReply(replyWith({ what: SUMMARY.what, todo: SUMMARY.todo }), { kind: "rescue", items: ["a", "b"] })).toEqual({ summary: { ...SUMMARY, groups: [[0, 1]] } });
  });
});

describe("summarizeTaskCard", () => {
  it("saves the sentences with the original note, masks secrets for the model and keeps the task's time", async () => {
    const summarizeCard = vi.fn(async () => SUMMARY);
    const { task, ask } = await fleetWith(summarizeCard);
    const { updatedAt } = task();
    const note: TaskCardNote = { ...SETUP, items: ["Thêm very-secret-value", "Mở cổng 8443"] };

    await ask(note);

    await vi.waitFor(() => expect(task().cardSummary?.note).toEqual(note), WAIT);
    expect(summarizeCard).toHaveBeenCalledWith({ title: "Task", note: { ...note, items: ["Thêm [redacted]", "Mở cổng 8443"] } });
    expect(task()).toMatchObject({ cardSummary: { note, ...SUMMARY }, updatedAt });
  });

  it("asks once per note, also after a failure, and again when the note changes", async () => {
    const summarizeCard = vi.fn<CardSummarizer>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(SUMMARY);
    const { task, ask, reportError } = await fleetWith(summarizeCard);

    await ask(SETUP);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledTimes(1), WAIT);
    await ask(SETUP);
    expect(summarizeCard).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(task().cardSummary ?? null).toBeNull();

    const changed: TaskCardNote = { ...SETUP, items: ["Tạo tài khoản", "Mở cổng 8443"] };
    await ask(changed);
    await vi.waitFor(() => expect(task().cardSummary?.note).toEqual(changed), WAIT);
    await ask(changed);
    expect(summarizeCard).toHaveBeenCalledTimes(2);
    expect(task().cardSummary?.note).toEqual(changed);
  });

  it("drops the reply to a note that changed meanwhile, and runs one summary at a time", async () => {
    const answers: ((summary: CardSummary) => void)[] = [];
    const { task, ask } = await fleetWith(() => new Promise((resolve) => answers.push(resolve)));
    const newer: TaskCardNote = { kind: "stopped", items: ["Chọn lại"] };

    await ask(SETUP);
    await vi.waitFor(() => expect(answers).toHaveLength(1), WAIT);
    await ask(newer);
    expect(answers).toHaveLength(1);
    answers[0]?.(SUMMARY);
    await vi.waitFor(() => expect(answers).toHaveLength(2), WAIT);
    expect(task().cardSummary ?? null).toBeNull();
    answers[1]?.(SUMMARY);
    await vi.waitFor(() => expect(task().cardSummary?.note).toEqual(newer), WAIT);
  });

  it("refuses a note without items", async () => {
    const { orchestrator, task } = await fleetWith(async () => SUMMARY);
    const handlers = createRequestHandlers(orchestrator, () => undefined);

    await expect(handlers.summarizeTaskCard({ taskId: task().id, note: { kind: "setup", items: [] } })).rejects.toThrow(InvalidParamsError);
  });
});

describe("the saved card summary", () => {
  it("is kept in the state file, and an older file loads without one", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-fleet-card-"));
    const state = await createStateWithTasks(root, [{}, { cardSummary: { note: SETUP, ...SUMMARY } }]);
    const store = new StateStore(join(root, "state.json"));

    await store.save(state);

    expect((await store.load()).tasks.map((task) => task.cardSummary)).toEqual([null, { note: SETUP, ...SUMMARY }]);
  });
});
