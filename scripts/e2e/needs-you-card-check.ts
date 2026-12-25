import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cardLinesOf, handoverGapOf, isCardText, MAX_CARD_LINES, mergeReasonLinesOf, personTodoText, type PullRequestReview, type Task, type TaskCardSummary } from "../../packages/shared/src/index.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { bodyWithBoxes, changePullRequest, createFakeRepository, FAILING_CI, FAKE_GH, openPullRequest, pullRequestIn, urlOf, type FakeRepository, type LedgerPullRequest } from "./setup-gate-samples.ts";

const SHOP = "p-shop";
const DEFAULT_WINDOW = { width: 1280, height: 860 };
const WHOLE_COLUMN_HEIGHT = 3_500;
const DETAIL_HEIGHT = 1_100;
const OTHER_ID = "0877daed-9635-45a5-bfa8-3d8318f9cfc4";
const CHECK_SETTLE_MS = 4_000;
const SAME_WORK = [
  "[before-merge] Thêm khoá `MAP_API_KEY` vào `apps/web/.env` của server staging",
  "[before-merge] **Điền khóa MAP_API_KEY** vào .env trên server staging",
  `[before-merge] Thêm MAP_API_KEY vào file \`.env\` của server staging (task ${OTHER_ID})`,
];
const OPEN_PORT = "[before-merge] Mở cổng 8443 trong `deploy/staging/nginx.conf` của server staging";
const THREE_WORKS = [SAME_WORK[0] ?? "", OPEN_PORT, "[before-merge] **Tạo tài khoản** gửi thư cho cửa hàng"];
const ONE_WORK_TEMPLATE = ["PR chờ bạn làm một việc trước khi merge.", "Mở task xem việc đó rồi xác nhận."];
const THREE_WORKS_TEMPLATE = ["Có 3 việc cần bạn làm trước khi merge.", "Mở task xem từng việc rồi xác nhận."];
const KEY_SUMMARY = ["Server staging còn thiếu khoá bản đồ.", "Thêm khoá MAP_API_KEY vào server."];
const APP_ENGLISH = ["Do this", "confirm it:", "yourself", "no agent", "CI failing", "Root cause", "Approve the", "or reject", "Rejected", "Needed:", "conflicts with", "Stopped", "Choose", "Which"];
const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ["a file or folder", /[\w.-]+\/[\w.-]+|\\|\.(?:ts|env|conf|md)\b/],
  ["a backtick", /`/],
  ["bold marks", /\*\*/],
  ["a task id", /\b[0-9a-f]{8}\b/i],
];
const LONGEST_SAMPLES = [
  ["Quy tắc nhập và quy tắc xuất đang trái nhau.", "Chọn giữ một trong hai quy tắc."],
  ["Server production còn thiếu khoá MAP_API_KEY.", "Thêm khoá đó."],
  ["Có 12 việc cần bạn làm trước khi merge.", "Thêm khoá MAP_API_KEY vào server."],
  ["Chương trình thưởng khách hàng đã dừng.", "Chọn hướng xử lý tiếp theo."],
  ["PR Reviewer Worker không merge được PR này.", "Mở GitHub rồi merge PR."],
];

const shotsDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "agent-fleet-needs-you-shots-"));
const work = mkdtempSync(join(tmpdir(), "agent-fleet-needs-you-calls-"));
const callLog = join(work, "calls.log");
const releaseFile = join(work, "release");
const listReleaseFile = join(work, "release-list");
let shop: FakeRepository;
let passed = 0;
let failed = 0;

function check(name: string, isPassed: boolean, detail = ""): void {
  if (isPassed) passed += 1;
  else failed += 1;
  console.log(`${isPassed ? "PASS" : "FAIL"} ${name}${detail ? `\n     ${detail.replaceAll("\n", "\n     ")}` : ""}`);
}

interface Sample {
  id: string;
  kind: string;
  group: string;
  title: string;
  raw: string[];
  expected: string[];
  pullRequest?: { number: number; boxes?: string[]; patch?: Partial<LedgerPullRequest>; review?: Partial<PullRequestReview> };
  task?: Partial<Task>;
}

const planStep = [{ role: "plan" as const, agentId: "a", waitForApproval: true }];
const reviewStep = [{ role: "review" as const, agentId: "a", waitForApproval: true }];
const MERGE_REASONS = mergeReasonLinesOf([{ code: "not-rerun", text: "2 tiêu chí chưa được chạy lại" }, { code: "code-unreviewed", text: "Code chưa được review" }]);
const FIX_TASK_TITLE = "Sửa PR tính phí giao hàng";
const REFUSED_DETAIL = "Each criterion must say how it is proven, after \"— Proof: …\": `src/cart/total.ts` adds up";
const REFUSED_GAP = handoverGapOf({ code: "no-proof", detail: REFUSED_DETAIL, items: ["`src/cart/total.ts` cộng đúng", "**Tổng tiền** không âm"] });
const RESCUE = {
  code: "left" as const,
  rootCause: `**Quy tắc nhập** trong \`src/import/rules.ts\` trái với quy tắc xuất, xem task ${OTHER_ID}`,
  why: "The worker looked at it and left it alone.",
  needed: "Choose which rule wins in `src/import/rules.ts`, then answer.",
  rescues: 0,
  at: new Date().toISOString(),
};
const STOP_NOTE = `Choose how long addresses are kept. **Two rules** disagree in \`src/exports/retention.ts\` (task ${OTHER_ID}).`;
const QUESTION_NOTE = `Which format does \`src/exports/orders.ts\` write? **CSV** or Excel, see task ${OTHER_ID}.`;
const UNFIXABLE = `Phải sửa \`deploy/ci.yml\`, xem **task** ${OTHER_ID}.`;
const BROKEN_CI_REASONS = ["CI failing: unit tests", UNFIXABLE];

const SAMPLES: Sample[] = [
  { id: "same", kind: "chờ setup, ba việc trùng nhau", group: "setup", title: `Hiện \`bản đồ\` trong **src/map/view.ts** (${OTHER_ID})`, raw: SAME_WORK, expected: KEY_SUMMARY, pullRequest: { number: 1, boxes: SAME_WORK } },
  { id: "three", kind: "chờ setup, ba việc khác nhau", group: "setup", title: "Thêm trang cửa hàng gần bạn", raw: THREE_WORKS, expected: ["Có 3 việc cần bạn làm trước khi merge.", KEY_SUMMARY[1] ?? ""], pullRequest: { number: 2, boxes: THREE_WORKS } },
  { id: "same-failed", kind: "chờ setup, ba việc trùng, tóm tắt lỗi", group: "setup", title: "Tìm đường (fake model fails)", raw: SAME_WORK, expected: ONE_WORK_TEMPLATE, pullRequest: { number: 3, boxes: SAME_WORK } },
  { id: "three-failed", kind: "chờ setup, ba việc khác nhau, tóm tắt lỗi", group: "setup", title: "Đo quãng đường (fake model fails)", raw: THREE_WORKS, expected: THREE_WORKS_TEMPLATE, pullRequest: { number: 4, boxes: THREE_WORKS } },
  { id: "names-file", kind: "chờ setup, tóm tắt có tên file", group: "setup", title: "Đổi nền bản đồ (answer with a file name)", raw: SAME_WORK.slice(0, 1), expected: ONE_WORK_TEMPLATE, pullRequest: { number: 5, boxes: SAME_WORK.slice(0, 1) } },
  { id: "broken-ci", kind: "PR cần người, lý do do app viết bằng tiếng Anh", group: "pull-request", title: "Lọc đơn hàng theo ngày", raw: [`Fix it yourself, no agent is working on it. ${BROKEN_CI_REASONS.join(" · ")}`], expected: ["CI đang lỗi, không agent nào sửa tiếp.", "Sửa CI rồi merge PR."], pullRequest: { number: 6, patch: { checks: FAILING_CI }, review: { decision: "blocked", checks: "failing", failingChecks: ["unit tests"], unfixableReason: UNFIXABLE, reasons: BROKEN_CI_REASONS } } },
  { id: "unproven", kind: "PR cần người, app biết lý do", group: "pull-request", title: "Tính giảm giá theo hạng thẻ", raw: MERGE_REASONS, expected: ["2 tiêu chí chưa được chạy lại và 1 lý do khác.", "Xem PR rồi merge."], pullRequest: { number: 7, review: { decision: "needs-human", reasons: MERGE_REASONS } }, task: { reviewSummary: "Đã đọc `src/price/tier.ts`.", isCodeUnreviewed: true, proofChecks: ["a", "b"].map((criterion) => ({ criterion, strength: "weak" as const, command: null, detail: "" })) } },
  { id: "stuck-fix", kind: "PR có task sửa đang chờ duyệt", group: "pull-request", title: "Tính phí giao hàng", raw: [`Its fix task waits for you: ${FIX_TASK_TITLE}`], expected: ["Task sửa PR đang chờ bạn.", "Mở task sửa đó để trả lời."], pullRequest: { number: 9, review: { decision: "needs-human", reasons: MERGE_REASONS } } },
  { id: "fix-task", kind: "task sửa PR chờ duyệt kết quả", group: "decide", title: FIX_TASK_TITLE, raw: ["Approve the finished review, or reject it"], expected: ["Kết quả đã kiểm xong.", "Xem kết quả rồi duyệt hoặc từ chối."], task: { stage: "awaiting-approval", steps: reviewStep, fixesPullRequest: { url: urlOf(9), branch: "feat/pr-9" } } },
  { id: "refused", kind: "task bị từ chối", group: "decide", title: "Sửa mã giảm giá", raw: [REFUSED_DETAIL], expected: ["Task bị từ chối: 2 tiêu chí chưa ghi cách chứng minh.", "Sửa task: thêm “— Proof: …”."], task: { stage: "failed", stopKind: "not-ready", handoverGaps: [REFUSED_GAP], needsPerson: REFUSED_DETAIL, failureReason: REFUSED_DETAIL, failureSummary: "Task bị từ chối." } },
  { id: "rescue", kind: "Rescue đã bỏ", group: "rescue-gave-up", title: "Nhập bảng giá", raw: [RESCUE.rootCause, RESCUE.needed], expected: ["Quy tắc nhập và quy tắc xuất trái nhau.", "Chọn giữ một trong hai quy tắc."], task: { stage: "failed", steps: reviewStep, rescueGaveUp: RESCUE, failureReason: RESCUE.why, failureSummary: "Task đã dừng." } },
  { id: "plan", kind: "chờ duyệt plan", group: "decide", title: "Thêm thẻ thành viên", raw: ["Approve the plan, or ask for changes"], expected: ["Plan đã viết xong.", "Đọc plan rồi duyệt hoặc yêu cầu sửa."], task: { stage: "awaiting-approval", steps: planStep } },
  { id: "result", kind: "chờ duyệt kết quả", group: "decide", title: "Gửi hoá đơn qua email", raw: ["Approve the finished review, or reject it"], expected: ["Kết quả đã kiểm xong.", "Xem kết quả rồi duyệt hoặc từ chối."], task: { stage: "awaiting-approval", steps: reviewStep } },
  { id: "question", kind: "thiếu thông tin", group: "decide", title: "Xuất danh sách đơn hàng", raw: [QUESTION_NOTE], expected: ["Task chưa nói xuất file dạng nào.", "Ghi rõ CSV hay Excel."], task: { stage: "on-hold", isHeld: true, readinessNote: QUESTION_NOTE } },
  { id: "stopped", kind: "task dừng vì lý do khác", group: "decide", title: "Lưu địa chỉ khách hàng", raw: [STOP_NOTE], expected: ["Task dừng vì chưa rõ giữ địa chỉ bao lâu.", "Chọn thời hạn giữ địa chỉ."], task: { stage: "failed", needsPerson: STOP_NOTE, failureReason: STOP_NOTE, failureSummary: "Task đã dừng." } },
  { id: "held", kind: "chờ setup, chưa có tóm tắt", group: "setup", title: "Chia sẻ vị trí (answer when released)", raw: SAME_WORK, expected: KEY_SUMMARY, pullRequest: { number: 8, boxes: SAME_WORK } },
];

function taskOf({ id, title, pullRequest, task }: Sample): Task {
  const at = new Date().toISOString();
  const finished: Partial<Task> = pullRequest ? { stage: "done", criteria: ["a", "b"], reviewVerdict: "clear", landings: [{ projectId: SHOP, branch: `feat/pr-${pullRequest.number}`, prUrl: urlOf(pullRequest.number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] } : {};
  return makeTask({ id, title, homeProjectId: SHOP, isChecked: true, createdAt: at, updatedAt: at, ...finished, ...task });
}

function reviewOf({ title, pullRequest }: Sample): PullRequestReview[] {
  if (!pullRequest) return [];
  const { number, boxes = [], patch, review } = pullRequest;
  const headSha = openPullRequest(shop, number, title, boxes.length > 0 ? bodyWithBoxes(boxes) : "Không có việc nào.", patch);
  return [{ id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: boxes, manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Đã đọc `src/map/view.ts`.", reviewPath: null, reviewError: null, decision: "waiting", reasons: [], checkedAt: new Date().toISOString(), mergedAt: null, fixTaskIds: [], fixRequestedSha: headSha, unfixableReason: null, statusComment: null, ...review }];
}

function createState({ work: directory, dataDir }: { work: string; dataDir: string }): object {
  shop = createFakeRepository(join(directory, "shop-github"), join(directory, "shop"));
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(SAMPLES.flatMap(reviewOf)));
  return { runs: [], tasks: SAMPLES.map(taskOf), workerSettings: [{ id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }] };
}

const withRelayedStage = (task: Task): Task => (task.id === "question" ? { ...task, stage: "needs-input" } : task);

interface CardOnScreen {
  group: string;
  what: string;
  todo: string;
  labels: string;
  tooltip: string;
  whole: string;
  button: string | null;
  lines: number;
  isCut: boolean;
}

const MEASURE = `(block) => {
  const card = block.closest('[data-testid="task-item"]').getBoundingClientRect();
  const texts = ["card-what", "card-todo"].map((name) => block.querySelector('[data-testid="' + name + '"]').lastChild);
  const rects = texts.flatMap((text) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    return [...range.getClientRects()];
  });
  const style = getComputedStyle(block);
  const isOutside = rects.some((rect) => rect.left < card.left || rect.right > card.right || rect.bottom > card.bottom);
  return { lines: new Set(rects.map((rect) => Math.round(rect.top))).size, isCut: isOutside || block.scrollHeight > block.clientHeight + 1 || style.webkitLineClamp !== "none" || style.overflow !== "visible", texts: texts.map((text) => text.textContent) };
}`;

const readCard = (page: any, id: string): Promise<CardOnScreen> =>
  page.evaluate(`(() => {
    const card = document.querySelector('[data-task-id="${id}"]');
    const block = card.querySelector('[data-testid="task-status-line"]');
    const { lines, isCut, texts } = (${MEASURE})(block);
    return { group: card.closest(".task-group").dataset.testid.replace("task-group-", ""), what: texts[0], todo: texts[1], labels: [...block.querySelectorAll(".visually-hidden")].map((label) => label.textContent.trim()).join(" "), tooltip: block.title, whole: card.innerText, button: card.querySelector('[data-testid="card-confirm-setup"]')?.textContent ?? null, lines, isCut };
  })()`);

const sentencesOf = async (page: any, id: string): Promise<string> => {
  const isShown = await page.evaluate(`Boolean(document.querySelector('[data-task-id="${id}"] [data-testid="card-what"]'))`);
  if (!isShown) return "";
  const { what, todo } = await readCard(page, id);
  return `${what} ${todo}`;
};

function forbiddenIn(text: string): string[] {
  return [...FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([name]) => name), ...APP_ENGLISH.filter((words) => text.includes(words)).map((words) => `"${words}"`)];
}

interface SummaryCall {
  kind: string;
  title: string;
  input: string;
}

function callsFor(title: string): SummaryCall[] {
  if (!existsSync(callLog)) return [];
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as SummaryCall);
  return calls.filter((call) => call.kind === "card" && call.title === title);
}

function sentNoteOf(title: string): string[] {
  const note = /<note>\n([\s\S]*)\n<\/note>/.exec(callsFor(title)[0]?.input ?? "")?.[1];
  return note ? ["     ghi chú app gửi đi tóm tắt:", ...note.split("\n").map((line) => `       ${line}`)] : [];
}

async function checkHeldReply(page: any): Promise<void> {
  const held = SAMPLES.find(({ id }) => id === "held");
  if (!held) throw new Error("No sample with a held reply");
  await waitUntil("the held summary to be asked", () => callsFor(held.title).length > 0, 60_000);
  const before = await sentencesOf(page, held.id);
  check("4. chưa có tóm tắt: thẻ hiện câu mẫu", before === ONE_WORK_TEMPLATE.join(" "), `thẻ: ${before}`);
  writeFileSync(releaseFile, "");
  await waitUntil("the released summary", async () => (await sentencesOf(page, held.id)) === KEY_SUMMARY.join(" "));
  check("4. có tóm tắt rồi: thẻ tự đổi sang câu tóm tắt", true, `thẻ: ${await sentencesOf(page, held.id)}`);
}

async function letWorkerCheckPullRequests(page: any): Promise<void> {
  const rewritten = SAMPLES.find(({ id }) => id === "broken-ci");
  if (!rewritten) throw new Error("No sample whose reasons the worker rewrites");
  await waitUntil("the original reasons to be summarized", () => callsFor(rewritten.title).length > 0);
  writeFileSync(listReleaseFile, "");
  await waitUntil("the reasons the worker wrote to be summarized", () => callsFor(rewritten.title).length > 1);
  await waitUntil("the summary of those reasons", async () => (await sentencesOf(page, rewritten.id)) === rewritten.expected.join(" "));
}

async function checkCards(page: any): Promise<void> {
  for (const sample of SAMPLES) {
    const card = await readCard(page, sample.id);
    const found = forbiddenIn(card.whole);
    console.log(`\n--- ${sample.kind} (${card.group})\n     ghi chú gốc:\n${[...sample.raw.map((line) => `       ${line}`), ...sentNoteOf(sample.title)].join("\n")}\n     thẻ, ${card.lines} dòng:\n       Chuyện gì:   ${card.what}\n       Bạn cần làm: ${card.todo}`);
    check(`1. ${sample.kind}: hai câu, tối đa ${MAX_CARD_LINES} dòng, không bị cắt`, card.group === sample.group && card.what !== "" && card.todo !== "" && card.lines <= MAX_CARD_LINES && !card.isCut && card.labels === "Chuyện gì: Bạn cần làm:" && card.tooltip.includes(card.what) && card.tooltip.includes(card.todo), `${card.lines} dòng, bị cắt: ${card.isCut}`);
    check(`2. ${sample.kind}: cả thẻ không có đường dẫn, backtick, **, id, câu tiếng Anh do app viết`, found.length === 0 && isCardText(card), found.join(", ") || card.whole.replaceAll(/\s*\n\s*/g, " | "));
    const sent = sentNoteOf(sample.title).join("\n");
    if (sent) check(`2. ${sample.kind}: app đã đọc đúng ghi chú gốc này`, sample.raw.every((line) => sent.includes(sample.group === "setup" ? personTodoText(line) : line)));
    check(`   ${sample.kind}: đúng câu mong đợi`, `${card.what} ${card.todo}` === sample.expected.join(" "), `mong đợi: ${sample.expected.join(" ")}`);
  }
  const same = await readCard(page, "same");
  check("2. tên riêng và chữ trên nút được giữ nguyên", same.todo.includes("MAP_API_KEY") && same.button === "Confirm setup is done", `${same.todo} | ${same.button}`);
}

async function checkCounts(page: any): Promise<void> {
  console.log("");
  const saved = async (daemon: any, id: string): Promise<TaskCardSummary | null> => ((await daemon("listTasks")) as Task[]).find((task) => task.id === id)?.cardSummary ?? null;
  const { page: view, daemon } = page;
  const [same, sameFailed, three] = [await readCard(view, "same"), await readCard(view, "same-failed"), await readCard(view, "three")];
  check("3. ba việc trùng nhau, có tóm tắt: thẻ hiện một việc", !/Có \d+ việc/.test(same.what), `${same.what} ${same.todo}\nnhóm: ${JSON.stringify((await saved(daemon, "same"))?.groups)}`);
  check("3. ba việc trùng nhau, tóm tắt lỗi: thẻ vẫn hiện một việc", sameFailed.what.includes("một việc"), `${sameFailed.what} ${sameFailed.todo}`);
  check("3. ba việc khác nhau: thẻ ghi số 3 và việc đầu tiên", three.what.includes("Có 3 việc") && three.todo.includes("MAP_API_KEY"), `${three.what} ${three.todo}\nnhóm: ${JSON.stringify((await saved(daemon, "three"))?.groups)}`);
  for (const id of ["same-failed", "three-failed", "names-file"]) {
    const card = await readCard(view, id);
    const { kind, raw } = SAMPLES.find((sample) => sample.id === id) ?? { kind: id, raw: [] };
    check(`4. ${kind}: thẻ hiện câu mẫu, không hiện ghi chú gốc`, (await saved(daemon, id)) === null && raw.every((note) => !card.whole.includes(personTodoText(note))), `${card.what} ${card.todo}`);
  }
}

async function checkLongestText(page: any): Promise<void> {
  for (const [what = "", todo = ""] of LONGEST_SAMPLES) {
    const { lines, isCut } = await page.evaluate(`(() => {
      const block = document.querySelector('[data-task-id="same"] [data-testid="task-status-line"]');
      const copy = block.cloneNode(true);
      block.after(copy);
      copy.querySelector('[data-testid="card-what"]').lastChild.textContent = ${JSON.stringify(what)};
      copy.querySelector('[data-testid="card-todo"]').lastChild.textContent = ${JSON.stringify(todo)};
      const measured = (${MEASURE})(copy);
      copy.remove();
      return measured;
    })()`);
    check(`1. câu dài ${what.length + todo.length + 1} ký tự vẫn vừa ${MAX_CARD_LINES} dòng`, isCardText({ what, todo }) && lines <= cardLinesOf({ what, todo }) && !isCut, `${lines} dòng: ${what} ${todo}`);
  }
}

async function checkDetail(page: any): Promise<void> {
  await page.evaluate(`document.querySelector('[data-task-id="same"]').click()`);
  await waitUntil("the task page", () => page.exists("setup-todos"));
  await page.resize(DEFAULT_WINDOW.width, DETAIL_HEIGHT, "light");
  await sleep(500);
  const rows: Array<{ text: string; top: number }> = await page.evaluate(`[...document.querySelectorAll('[data-testid="task-detail"] [data-testid="setup-todo"]')].map((row) => ({ text: row.textContent, top: Math.round(row.getBoundingClientRect().top) }))`);
  const expected = SAME_WORK.map(personTodoText);
  check("5. trang chi tiết hiện nguyên văn từng việc setup, mỗi việc một dòng", JSON.stringify(rows.map(({ text }) => text)) === JSON.stringify(expected) && new Set(rows.map(({ top }) => top)).size === expected.length, rows.map(({ text }) => text).join("\n"));
  await page.shoot("5-task-detail-setup");
  await closeDetail(page);
  await page.evaluate(`document.querySelector('[data-task-id="unproven"]').click()`);
  await waitUntil("the reasons", () => page.exists("needs-person"));
  const lines: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="needs-person-line"]')].map((line) => line.textContent)`);
  check("5. trang chi tiết của PR hiện mỗi lý do một dòng", JSON.stringify(lines) === JSON.stringify(MERGE_REASONS), lines.join("\n"));
  await closeDetail(page);
  await page.resize(DEFAULT_WINDOW.width, DEFAULT_WINDOW.height, "light");
}

async function closeDetail(page: any): Promise<void> {
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await waitUntil("the task page to close", async () => !(await page.exists("task-detail")));
}

const boxesIn = (number: number): string[] => pullRequestIn(shop, number).body.split("\n").filter((line) => line.startsWith("- ["));

async function checkPullRequestsNow(page: any): Promise<void> {
  await page.click("tab-prs");
  await page.evaluate(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Check PRs now").click()`);
  await sleep(CHECK_SETTLE_MS);
  await page.click("tab-tasks");
}

async function confirmFromCard(page: any, id: string): Promise<string[]> {
  await page.evaluate(`document.querySelector('[data-task-id="${id}"] [data-testid="card-confirm-setup"]').click()`);
  await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
  const items: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="confirm-dialog"] li')].map((item) => item.textContent)`);
  await page.click("confirm-ok");
  return items;
}

async function checkConfirm(page: any): Promise<void> {
  const before = boxesIn(1);
  changePullRequest(shop, 1, { body: bodyWithBoxes([...SAME_WORK, OPEN_PORT]) });
  const listed = await confirmFromCard(page, "same");
  await waitUntil("the boxes on GitHub", () => boxesIn(1).some((box) => box.startsWith("- [x]")));
  const after = boxesIn(1);
  check("6. bấm xác nhận trên thẻ đã gộp: hộp thoại liệt kê đủ, mọi ô setup gốc được tick", listed.length === SAME_WORK.length && SAME_WORK.every((box) => after.includes(`- [x] ${box}`)), `trước:\n${before.join("\n")}\nsau:\n${after.join("\n")}`);
  await checkPullRequestsNow(page);
  check("7. còn một việc khác chưa xác nhận: PR vẫn mở sau lượt kiểm tra kế tiếp", pullRequestIn(shop, 1).state === "OPEN" && boxesIn(1).includes(`- [ ] ${OPEN_PORT}`), `trạng thái PR: ${pullRequestIn(shop, 1).state}`);
  await waitUntil("the card of the work that is left", async () => (await sentencesOf(page, "same")) !== "");
  await confirmFromCard(page, "same");
  await waitUntil("the last box on GitHub", () => boxesIn(1).every((box) => box.startsWith("- [x]")));
  await checkPullRequestsNow(page);
  await waitUntil("the merge", () => pullRequestIn(shop, 1).state === "MERGED");
  check("7. xác nhận nốt việc đó: PR được merge ở lượt kiểm tra sau", true, `trạng thái PR: ${pullRequestIn(shop, 1).state}`);
}

await buildAppWhenOutdated();
const environment = { AGENT_FLEET_GH: FAKE_GH, AGENT_FLEET_CLAUDE: resolve(import.meta.dirname, "fake-summarizer.mjs"), AGENT_FLEET_FAKE_SUMMARY_LOG: callLog, AGENT_FLEET_FAKE_SUMMARY_RELEASE: releaseFile, AGENT_FLEET_FAKE_GH_LIST_RELEASE: listReleaseFile };
try {
  await withIsolatedApp({ name: "needs-you", projects: [{ id: SHOP, name: "shop" }], createState, environment, shotsDir, viewport: DEFAULT_WINDOW, changeTask: withRelayedStage } as any, async (session: any) => {
    const { page } = session;
    await page.click("tab-tasks");
    await checkHeldReply(page);
    await letWorkerCheckPullRequests(page);
    await page.shoot("1-board-default-window");
    await checkCards(page);
    await checkCounts(session);
    await checkLongestText(page);
    await page.resize(DEFAULT_WINDOW.width, WHOLE_COLUMN_HEIGHT, "light");
    const column = await page.evaluate(`(() => { const { x, y, width } = document.querySelector('[data-testid="task-column-needs-you"]').getBoundingClientRect(); return { x, y, width }; })()`);
    await page.shoot("1-needs-you-column", { ...column, height: WHOLE_COLUMN_HEIGHT - column.y });
    await page.resize(DEFAULT_WINDOW.width, DEFAULT_WINDOW.height, "light");
    await checkDetail(page);
    await checkConfirm(page);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed}/${passed + failed} checks passed; screenshots in ${shotsDir}`);
console.log(failed === 0 ? "PASS" : `FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
