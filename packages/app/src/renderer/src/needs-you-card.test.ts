import { describe, expect, it } from "vitest";
import { cardNoteOf, cardTitleOf, cardLinesOf, groupSetupTodos, handoverGapOf, isCardText, MAX_CARD_NOTE_ITEM_LENGTH, mergeReasonLinesOf, readCardGroups, suspectTodoOf, type HandoverGapFacts, type LandingPullRequest, type PullRequestReview, type Task, type TaskCardNote, type WorkerInfo } from "@agent-fleet/shared";
import type { BoardContext } from "./board-groups";
import { actionLinesOf } from "./board-pull-requests";
import { missingCardNoteOf, needsYouCardOf } from "./needs-you-card";
import { makeRescueGiveUp, makeTask, SAMPLE_NOW } from "./sample-task";

const URL = "https://example.invalid/pull/1";
const CHECKED_AT = "2026-12-24T11:30:00.000Z";
const WORKER = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 10, lastCheckedAt: CHECKED_AT } as unknown as WorkerInfo;
const ADD_KEY = "[before-merge] Thêm khoá `MAP_API_KEY` vào `apps/web/.env` của server staging";
const ADD_KEY_AGAIN = "[before-merge] **Điền MAP_API_KEY** vào .env trên server staging";
const OPEN_PORT = "[before-merge] Mở cổng 8443 trên server staging";
const CREATE_ACCOUNT = "[before-merge] Tạo tài khoản gửi thư cho cửa hàng";
const MANUAL = '[before-merge] Kiểm tay tiêu chí "Bản đồ hiện đúng"';
const SUSPECT = `[before-merge] ${suspectTodoOf("shop: `test/map.test.ts` (existing test changed)")}`;
const SUMMARY = { what: "Server staging còn thiếu khoá bản đồ.", todo: "Thêm khoá MAP_API_KEY vào server." };

function boardOf(task: Task, review: Partial<PullRequestReview> | null = null): BoardContext {
  const reviewsByUrl = new Map(review ? [[URL, { url: URL, projectId: "p1", checkedAt: CHECKED_AT, checks: "passing", mergeable: "MERGEABLE", failingChecks: [], isDraft: false, manualChecks: [], manualChecksDone: [], reasons: [], reviewVerdict: "clear", ...review } as unknown as PullRequestReview]] : []);
  return { tasksById: new Map([[task.id, task]]), now: SAMPLE_NOW, rescuerActs: true, pullRequests: { reviewsByUrl, fixTasksByUrl: new Map(), earlierByUrl: new Map(), worker: WORKER } };
}

function doneTask(overrides: Partial<Task> = {}, setupTodos: string[] = []): Task {
  const pullRequest: LandingPullRequest = { setupTodos, checks: "passing", failingChecks: [], mergeable: "MERGEABLE", isDraft: false, checkedAt: "2026-12-24T11:00:00.000Z" } as unknown as LandingPullRequest;
  return makeTask({ stage: "done", landings: [{ projectId: "p1", branch: "feat/a", prUrl: URL, autoMerge: false, state: "open", note: null, pullRequest }], ...overrides });
}

const setupCard = (todos: string[], cardSummary: Task["cardSummary"] = null) => {
  const task = doneTask({ cardSummary }, todos);
  return needsYouCardOf(task, boardOf(task, { manualChecks: todos, headSha: "a", reviewedSha: "a" }));
};
const setupNote = (...todos: string[]): TaskCardNote => ({ kind: "setup", items: todos.map((todo) => todo.replace("[before-merge] ", "").replaceAll("**", "")) });
const refused = (...codes: HandoverGapFacts["code"][]) => makeTask({ stage: "failed", stopKind: "not-ready", handoverGaps: codes.map((code) => handoverGapOf({ code, detail: "The English detail", items: ["a", "b"] })) });
const cardOf = (task: Task, review: Partial<PullRequestReview> | null = null) => needsYouCardOf(task, boardOf(task, review));

describe("needsYouCardOf, setup", () => {
  it("counts rewordings of one piece of work once, with or without a summary", () => {
    const todos = [ADD_KEY, ADD_KEY_AGAIN];

    expect(setupCard(todos)).toEqual({ what: "PR chờ bạn làm một việc trước khi merge.", todo: "Mở task xem việc đó rồi xác nhận.", note: setupNote(...todos) });
    expect(setupCard(todos, { note: setupNote(...todos), ...SUMMARY, groups: [[0, 1]] })).toMatchObject(SUMMARY);
  });

  it("says how many different works there are and names the first from the summary", () => {
    const todos = [ADD_KEY, OPEN_PORT, CREATE_ACCOUNT];

    expect(setupCard(todos)).toMatchObject({ what: "Có 3 việc cần bạn làm trước khi merge.", todo: "Mở task xem từng việc rồi xác nhận." });
    expect(setupCard(todos, { note: setupNote(...todos), ...SUMMARY, groups: [[0], [1], [2]] })).toMatchObject({ what: "Có 3 việc cần bạn làm trước khi merge.", todo: SUMMARY.todo });
  });

  it("counts all manual criteria as one work and all test files as one", () => {
    expect(setupCard([ADD_KEY, MANUAL, MANUAL.replace("Bản đồ", "Giỏ hàng"), SUSPECT])?.what).toBe("Có 3 việc cần bạn làm trước khi merge.");
    expect(setupCard([MANUAL, SUSPECT])).toMatchObject({ what: "Có 2 việc cần bạn làm trước khi merge.", todo: "Kiểm tay 1 tiêu chí trước.", note: null });
  });

  it("needs no model when only test files or manual criteria are left", () => {
    expect(setupCard([SUSPECT])).toEqual({ what: "PR sửa 1 file test cũ.", todo: "Xem các file đó rồi xác nhận.", note: null });
    expect(setupCard([MANUAL])).toEqual({ what: "1 tiêu chí cần bạn kiểm tay.", todo: "Kiểm từng tiêu chí rồi xác nhận.", note: null });
  });

  it("ignores a summary written for other setup work, and asks for a new one", () => {
    const stale = { note: setupNote(OPEN_PORT), ...SUMMARY, groups: [[0]] };
    const task = doneTask({ cardSummary: stale }, [ADD_KEY]);
    const card = needsYouCardOf(task, boardOf(task));

    expect(card?.what).toBe("PR chờ bạn làm một việc trước khi merge.");
    expect(card && missingCardNoteOf(task, card)).toEqual(setupNote(ADD_KEY));
  });
});

describe("needsYouCardOf, the other cards", () => {
  it("says the first reason a pull request waits for a person, and how many more", () => {
    const reasons = mergeReasonLinesOf([{ code: "not-rerun", text: "2 tiêu chí chưa được chạy lại" }, { code: "code-unreviewed", text: "Code chưa được review" }]);

    expect(cardOf(doneTask(), { decision: "needs-human", reasons })).toEqual({ what: "2 tiêu chí chưa được chạy lại và 1 lý do khác.", todo: "Xem PR rồi merge.", note: null });
  });

  it("hands the English reason of a pull request to the model and shows the template meanwhile", () => {
    const card = cardOf(doneTask(), { decision: "needs-human", reasons: ["It changes `deploy/main.yml`"] });

    expect(card).toEqual({ what: "PR này không tự merge được.", todo: "Mở PR xem lý do, rồi sửa hoặc merge.", note: { kind: "pull-request", items: ["It changes `deploy/main.yml`"] } });
  });

  it.each(["no-proof", "no-criteria", "spec", "uncovered", "lands-locally", "rescuer-off", "no-developer", "refused-command"] as const)("says why a task was refused for %s and what to change", (code) => {
    const card = cardOf(refused(code));

    expect(card && isCardText(card)).toBe(true);
    expect(card?.what).not.toBe("Task chưa đủ điều kiện để chạy.");
    expect(card?.note).toBeNull();
  });

  it("keeps the exact reason of a refusal", () => {
    expect(cardOf(refused("no-proof"))).toMatchObject({ what: "Task bị từ chối: 2 tiêu chí chưa ghi cách chứng minh.", todo: "Sửa task: thêm “— Proof: …”." });
    expect(cardOf(refused("no-proof", "uncovered", "spec"))).toMatchObject({ what: "Task bị từ chối vì 3 lý do.", todo: "Mở task xem lý do rồi sửa task." });
  });

  it.each([
    ["a plan to approve", { stage: "awaiting-approval", steps: [{ role: "plan", agentId: "a", waitForApproval: true }] }, "Plan đã viết xong.", null],
    ["a result to approve", { stage: "awaiting-approval", steps: [{ role: "review", agentId: "a", waitForApproval: true }] }, "Kết quả đã kiểm xong.", null],
    ["missing information", { stage: "needs-input", readinessNote: "Which file?" }, "Task còn thiếu thông tin.", { kind: "needs-input", items: ["Which file?"] }],
    ["a given up rescue", { stage: "failed", rescueGaveUp: makeRescueGiveUp() }, "Rescue đã bỏ task này.", { kind: "rescue", items: ["Hai quy tắc trái nhau.", "Chọn một quy tắc."] }],
    ["another stop", { stage: "failed", needsPerson: "Choose one" }, "Task đã dừng và chờ bạn quyết.", { kind: "stopped", items: ["Choose one"] }],
  ] as [string, Partial<Task>, string, TaskCardNote | null][])("shows the template of %s", (_name, overrides, what, note) => {
    const card = cardOf(makeTask(overrides));

    expect(card).toMatchObject({ what, note });
    expect(card && isCardText(card)).toBe(true);
  });

  it("falls back to the template when a saved summary breaks the rules of a card", () => {
    const note: TaskCardNote = { kind: "stopped", items: ["Choose one"] };

    expect(cardOf(makeTask({ stage: "failed", needsPerson: "Choose one", cardSummary: { note, what: "Có lỗi trong src/cart.ts.", todo: "Chọn một cách.", groups: [[0]] } }))?.what).toBe("Task đã dừng và chờ bạn quyết.");
  });

  it("gives no card to a task that does not need a person", () => {
    expect(cardOf(makeTask({ stage: "developing" }))).toBeNull();
  });
});

describe("isCardText", () => {
  const good = "Chọn một quy tắc.";

  it("keeps product names, setting names and button words", () => {
    expect(isCardText({ what: "Node.js còn thiếu MAP_API_KEY.", todo: "Thêm rồi bấm Confirm setup is done." })).toBe(true);
  });

  it.each([
    ["empty text", " "],
    ["two sentences", "Có lỗi. Chưa sửa."],
    ["a file", "Lỗi ở cart.ts."],
    ["a folder", "Lỗi ở thư mục checkout/discount."],
    ["an absolute folder", "Lỗi ở /etc/nginx nhé."],
    ["a Windows folder", "Lỗi ở C:\\data nhé."],
    ["a link", "Xem lỗi ở https://example.invalid/1."],
    ["a backtick", "Thiếu khoá `MAP_API_KEY`."],
    ["bold marks", "**Thiếu** khoá bản đồ."],
    ["a task id", "Task 0877daed đã dừng."],
    ["a full id", "Task 0877daed-9635-45a5-bfa8-3d8318f9cfc4 đã dừng."],
    ["a short commit", "Lỗi từ commit cce6bc0."],
    ["English", "Fix it yourself."],
    ["English with one Vietnamese word", "Fix it yourself, the agent is not đang chạy."],
    ["too much text", `Có ${"rất ".repeat(20)}nhiều lỗi.`],
  ])("refuses %s", (_name, what) => {
    expect(isCardText({ what, todo: good })).toBe(false);
  });

  it("counts the lines of both sentences together, capitals being wider", () => {
    const what = "Có 3 việc cần bạn làm trước khi merge.";

    expect(isCardText({ what, todo: "Thêm khoá MAP_API_KEY vào server." })).toBe(true);
    expect(cardLinesOf({ what, todo: "Thêm khoá MAP_API_KEY vào server staging." })).toBe(4);
    expect(cardLinesOf({ what: "M".repeat(40), todo: good })).toBe(4);
  });
});

describe("groupSetupTodos", () => {
  it.each([
    ["different keys", "Thêm khoá MAP_API_KEY vào server", "Thêm khoá PAY_API_KEY vào server"],
    ["different servers", "Mở cổng 8443 trên server staging cho dịch vụ bản đồ", "Mở cổng 8443 trên server production cho dịch vụ bản đồ"],
    ["different ports", "Mở cổng 8443 trên server", "Mở cổng 8444 trên server"],
    ["opposite actions", "Bật tính năng bản đồ", "Tắt tính năng bản đồ"],
    ["a negation", "Xoá bảng đơn hàng cũ", "Không xoá bảng đơn hàng cũ"],
    ["different folders", "Thêm MAP_API_KEY vào apps/web/.env", "Thêm MAP_API_KEY vào apps/api/.env"],
    ["more work in one of them", "Khởi động lại server", "Khởi động lại server rồi xoá cache bản đồ"],
  ])("keeps %s apart", (_name, left, right) => {
    expect(groupSetupTodos([left, right])).toEqual([[0], [1]]);
  });

  it("joins the same work written with another tone mark, verb or path", () => {
    expect(groupSetupTodos(["Thêm khoá `MAP_API_KEY` vào `apps/web/.env` trên server", "Mở cổng 8443", "**Điền khóa MAP_API_KEY** vào .env của server (task 0877daed)"])).toEqual([[0, 2], [1]]);
  });
});

describe("the parts of a card", () => {
  it("reads one-based groups that hold every item once, first item first", () => {
    expect(readCardGroups([[3], [2, 1]], 3)).toEqual([[0, 1], [2]]);
    expect(readCardGroups([[1], [1, 2]], 2)).toBeNull();
    expect(readCardGroups([[1]], 2)).toBeNull();
    expect(readCardGroups([[0, 1]], 2)).toBeNull();
  });

  it("cuts a long item between words, so no part of a secret is left to send", () => {
    const [item = ""] = cardNoteOf("stopped", [`${"a ".repeat(MAX_CARD_NOTE_ITEM_LENGTH / 2 - 4)}secret-value-at-the-cut`])?.items ?? [];

    expect(item.endsWith("a")).toBe(true);
    expect(cardNoteOf("stopped", ["  "])).toBeNull();
  });

  it("shows a title without files, folders, marks and ids", () => {
    expect(cardTitleOf("Sửa `total` trong **src/cart/total.ts** (0877daed-9635-45a5-bfa8-3d8318f9cfc4)")).toBe("Sửa total trong (tệp)");
    expect(cardTitleOf("Dọn packages/shop và bật/tắt CI/CD 24/7")).toBe("Dọn (thư mục) và bật/tắt CI/CD 24/7");
  });

  it("puts each reason of a pull request on its own line", () => {
    const reasons = ["CI failing: test", "It conflicts with its base branch"];

    expect(actionLinesOf({ kind: "needs-person", action: `Fix it yourself. ${reasons.join(" · ")}`, reasons })).toEqual(["Fix it yourself.", ...reasons]);
    expect(actionLinesOf({ kind: "needs-person", action: "Merge it yourself.", reasons: ["off"] })).toEqual(["Merge it yourself."]);
  });
});
