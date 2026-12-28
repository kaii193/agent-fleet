import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mergeReasonLinesOf, suspectTodoOf, type PullRequestReview, type Task } from "../../packages/shared/src/index.ts";
import { unprovenReasonsOf } from "../../packages/daemon/src/task-coordinator.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { bodyWithBoxes, createFakeRepository, FAKE_GH, openPullRequest, pullRequestIn, urlOf, type FakeRepository } from "./setup-gate-samples.ts";

const SHOP = "p-shop";
const VIEWPORT = { width: 1500, height: 1000 };
const TALL_VIEWPORT = { width: 1500, height: 1500 };
const MAX_REASON_LINES = 3;
const OLD_TESTS = Array.from({ length: 11 }, (_, index) => `packages/checkout/test/discount/old-case-${index + 1}.test.ts`);
const CHANGES = OLD_TESTS.map((path) => `shop: \`${path}\` (existing test changed)`);
const BOXES = CHANGES.map(suspectTodoOf);
const CRITERIA = Array.from({ length: 7 }, (_, index) => `Tiêu chí ${index + 1} chạy đúng — Proof: \`node test/case-${index + 1}.mjs\``);
const REVIEW_SUMMARY = "Đã đọc toàn bộ thay đổi và các test đi kèm.";
const conclusionFor = (index: number): string => `Chỉ đổi tên hàm ở ca ${index + 1}, phép kiểm giữ nguyên.`;

interface Sample {
  id: string;
  title: string;
  number: number;
  conclusions: (index: number) => string;
  countsFiles: boolean;
  detailShot: string;
}

const SAMPLES: Sample[] = [
  { id: "looked-at", title: "Tính giảm giá theo hạng thẻ", number: 1, conclusions: conclusionFor, countsFiles: false, detailShot: "12-detail" },
  { id: "boxes-open", title: "Gộp mã giảm giá", number: 2, conclusions: () => "Chưa có kết luận của agent review", countsFiles: true, detailShot: "12-detail-setup" },
];

const shotsDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "agent-fleet-pr-reason-shots-"));
let shop: FakeRepository;
let failures = 0;

function check(name: string, passed: boolean, detail = ""): void {
  if (!passed) failures += 1;
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function finishedTask({ id, title, number }: Sample): Task {
  const at = new Date().toISOString();
  return makeTask({
    id, title, homeProjectId: SHOP, stage: "done", isChecked: true, criteria: CRITERIA, reviewVerdict: "clear", suspectChanges: CHANGES, createdAt: at, updatedAt: at,
    proofChecks: CRITERIA.map((criterion) => ({ criterion, strength: "rerun", command: "node test/case.mjs", detail: "" })),
    landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }],
  });
}

function reviewOf({ number, title }: Sample, headSha: string, overrides: Partial<PullRequestReview>): PullRequestReview {
  return { id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: BOXES, manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: REVIEW_SUMMARY, reviewPath: null, reviewError: null, decision: "needs-human", reasons: [], checkedAt: new Date().toISOString(), mergedAt: null, fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, statusComment: null, ...overrides };
}

function createState({ work, dataDir }: { work: string; dataDir: string }): object {
  shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const [lookedAt, boxesOpen] = SAMPLES as [Sample, Sample];
  const tasks = SAMPLES.map(finishedTask);
  const open = ({ number, title }: Sample) => openPullRequest(shop, number, title, bodyWithBoxes(BOXES));
  const notes = BOXES.map((box, index) => ({ check: box, note: conclusionFor(index) }));
  const reasons = mergeReasonLinesOf(unprovenReasonsOf(tasks[0]!));
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify([
    reviewOf(lookedAt, open(lookedAt), { manualChecksDone: BOXES, manualCheckNotes: notes, reasons }),
    reviewOf(boxesOpen, open(boxesOpen), {}),
  ]));
  // In merge mode the worker merges the first pull request while its page is read: its old tests are all confirmed.
  return { runs: [], tasks, workerSettings: [{ id: "pr-reviewer", isEnabled: true, mode: "shadow", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }] };
}

const linesOf = (selector: string): string => `(() => {
  const box = document.querySelector(${JSON.stringify(selector)});
  const range = document.createRange();
  range.selectNodeContents(box);
  return { text: box.innerText, lines: Math.round(range.getBoundingClientRect().height / parseFloat(getComputedStyle(box).lineHeight)), hidden: box.scrollHeight > box.clientHeight + 1 };
})()`;

async function checkCard(page: any, { id, title, number, countsFiles }: Sample): Promise<void> {
  const card = `[data-task-id="${id}"]`;
  await waitUntil(`the card of ${title}`, () => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(`${card} [data-testid="task-review-result"]`)}))`));
  const reason = await page.evaluate(linesOf(`${card} [data-testid="task-status-line"]`));
  check(`${id}: the reason on the card is at most ${MAX_REASON_LINES} lines`, reason.lines >= 1 && reason.lines <= MAX_REASON_LINES && !reason.hidden, `${reason.lines} lines: ${reason.text}`);
  check(`${id}: it ${countsFiles ? "counts the 11 old tests and " : ""}names no file or missing criterion`, reason.text.includes("11 file test cũ") === countsFiles && !reason.text.includes("old-case") && !reason.text.includes("tiêu chí"));
  const result: string = await page.evaluate(`document.querySelector(${JSON.stringify(`${card} [data-testid="task-review-result"]`)}).innerText`);
  check(`${id}: the card shows the review result`, result.includes("Review: không thấy lỗi"), result);
  const link: string = await page.evaluate(`document.querySelector(${JSON.stringify(`${card} [data-testid="pr-chip"]`)})?.title ?? ""`);
  check(`${id}: the card links the pull request`, link.includes(urlOf(number)), link);
}

async function checkDetail(page: any, { id, conclusions, detailShot }: Sample): Promise<void> {
  await page.evaluate(`document.querySelector(${JSON.stringify(`[data-task-id="${id}"]`)}).click()`);
  await waitUntil("the changed files", () => page.exists("changed-files"));
  await page.resize(TALL_VIEWPORT.width, TALL_VIEWPORT.height, "light");
  const rows: Array<{ text: string; top: number; isOneLine: boolean }> = await page.evaluate(`[...document.querySelectorAll('[data-testid="changed-file"]')].map((row) => ({ text: row.innerText, top: Math.round(row.getBoundingClientRect().top), isOneLine: row.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(row).lineHeight) }))`);
  const isEveryFileShown = OLD_TESTS.every((path, index) => rows[index]?.text.includes(path) && rows[index]?.text.includes(conclusions(index)));
  check(`${id}: the task page lists the 11 files, one line each, with the conclusion of the agent review`, rows.length === OLD_TESTS.length && new Set(rows.map(({ top }) => top)).size === rows.length && rows.every(({ isOneLine }) => isOneLine) && isEveryFileShown, `${rows.length} rows\n${rows.map(({ text }) => `    ${text}`).join("\n")}`);
  await page.shoot(detailShot);
  await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
}

async function closeDetail(page: any): Promise<void> {
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await waitUntil("the task page to close", async () => !(await page.exists("task-detail")));
}

async function checkConfirm({ page, requests }: any): Promise<void> {
  await page.evaluate(`document.querySelector('[data-testid="task-detail"] [data-testid="confirm-setup"]').click()`);
  await waitUntil("the confirm dialog", () => page.exists("confirm-dialog"));
  await page.click("confirm-ok");
  const sent = await waitUntil("the confirmation", async () => requests.find((request: any) => request.method === "confirmPullRequestSetup" && request.ok !== null));
  const body = await waitUntil("the boxes on GitHub", async () => {
    const text = pullRequestIn(shop, 2).body;
    return text.includes("- [x]") && text;
  });
  const ticked = BOXES.filter((box) => body.includes(`- [x] ${box}`)).length;
  check("boxes-open: confirming sends all 11 boxes and ticks each of them", sent.ok && sent.params.items.length === BOXES.length && ticked === BOXES.length, `sent ${sent.params.items.length}, ticked ${ticked}`);
}

await buildAppWhenOutdated();
await withIsolatedApp({ name: "pr-reason", projects: [{ id: SHOP, name: "shop" }], createState, environment: { AGENT_FLEET_GH: FAKE_GH }, shotsDir, viewport: VIEWPORT } as any, async (session: any) => {
  const { page } = session;
  await page.click("tab-tasks");
  for (const sample of SAMPLES) await checkCard(page, sample);
  await page.shoot("11-card");
  const [lookedAt, boxesOpen] = SAMPLES as [Sample, Sample];
  await checkDetail(page, lookedAt);
  await closeDetail(page);
  await checkDetail(page, boxesOpen);
  await checkConfirm(session);
});
console.log(`Screenshots: ${shotsDir}`);
console.log(failures === 0 ? "PASS" : `FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
