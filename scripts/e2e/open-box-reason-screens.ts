import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isCardText, MAX_CARD_LINES, type PullRequestReview, type Task } from "../../packages/shared/src/index.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { bodyWithBoxes, createFakeRepository, FAILING_CI, FAKE_GH, openPullRequest, SETUP_KEY, urlOf } from "./setup-gate-samples.ts";

const SHOP = "p-shop";
const VIEWPORT = { width: 1500, height: 1000 };
const BOX_TEXT = SETUP_KEY.replace("[before-merge] ", "");
const CARD_WHAT = "PR chờ bạn làm một việc trước khi merge.";
const CARD_TODO = "Mở task xem việc đó rồi xác nhận.";
const FIX_TASK_ID = "f1c5ta5k-0000-0000-0000-000000000000";
const STOP_CAUSE = "Task đã dùng hết 8 vòng mà test giỏ hàng vẫn hỏng. Bạn cần mở task sửa, xem vòng cuối rồi bấm Resume để cấp thêm vòng, hoặc tự sửa pull request.";
const NOT_CREATED = "mô tả viết sẵn cho task sửa không qua được cửa kiểm tra (2 tiêu chí chưa ghi cách chứng minh). Bạn cần tự sửa pull request này, hoặc tạo một task sửa có “— Proof: …” ở mỗi tiêu chí.";

interface Sample {
  id: string;
  title: string;
  number: number;
  shot: string;
  fields: Partial<PullRequestReview>;
  expected: string[];
}

const SAMPLES: Sample[] = [
  { id: "fix-stopped", title: "Tính giảm giá theo hạng thẻ", number: 1, shot: "1-fix-task-stopped", fields: { fixTaskIds: [FIX_TASK_ID] }, expected: [`task sửa ${FIX_TASK_ID.slice(0, 8)} đã dừng`, STOP_CAUSE] },
  { id: "fix-not-created", title: "Gộp mã giảm giá", number: 2, shot: "2-fix-task-not-created", fields: { unfixableReason: NOT_CREATED }, expected: ["Agent Fleet không tự sửa được", NOT_CREATED] },
];

const shotsDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "agent-fleet-open-box-shots-"));
let failures = 0;

function check(name: string, passed: boolean, detail = ""): void {
  if (!passed) failures += 1;
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function finishedTask({ id, title, number }: Sample): Task {
  const at = new Date().toISOString();
  return makeTask({ id, title, homeProjectId: SHOP, stage: "done", isChecked: true, createdAt: at, updatedAt: at, landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] });
}

function stoppedFixTask(): Task {
  const at = new Date().toISOString();
  return makeTask({ id: FIX_TASK_ID, title: "Fix CI on PR #1: unit tests", homeProjectId: SHOP, stage: "failed", isChecked: true, isStoppedByPerson: true, stopKind: "budget", needsPerson: STOP_CAUSE, createdAt: at, updatedAt: at, fixesPullRequest: { url: urlOf(1), branch: "feat/pr-1", mergeBase: null } });
}

function reviewBeforeCheck({ number, title, fields }: Sample, headSha: string): PullRequestReview {
  return { id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "failing", failingChecks: ["unit tests"], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: [SETUP_KEY], manualChecksDone: [], reviewedSha: null, reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "blocked", reasons: [], checkedAt: new Date().toISOString(), mergedAt: null, fixTaskIds: [], fixRequestedSha: headSha, unfixableReason: null, statusComment: null, ...fields };
}

function createState({ work, dataDir }: { work: string; dataDir: string }): object {
  const shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const open = ({ number, title }: Sample) => openPullRequest(shop, number, title, bodyWithBoxes([SETUP_KEY]), { checks: FAILING_CI });
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(SAMPLES.map((sample) => reviewBeforeCheck(sample, open(sample)))));
  return { runs: [], tasks: [...SAMPLES.map(finishedTask), stoppedFixTask()], workerSettings: [{ id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: [SHOP], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 }] };
}

const textOf = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`;
const cardSelectorOf = ({ id }: Sample): string => `[data-task-id="${id}"]`;

interface CardOnScreen {
  what: string;
  todo: string;
  lines: number;
}

const readSentences = (page: any, sample: Sample): Promise<CardOnScreen> =>
  page.evaluate(`(() => {
    const texts = ["card-what", "card-todo"].map((name) => document.querySelector(${JSON.stringify(cardSelectorOf(sample))} + ' [data-testid="' + name + '"]').lastChild);
    const tops = texts.flatMap((text) => {
      const range = document.createRange();
      range.selectNodeContents(text);
      return [...range.getClientRects()].map((rect) => Math.round(rect.top));
    });
    return { what: texts[0].textContent, todo: texts[1].textContent, lines: new Set(tops).size };
  })()`);

async function checkCard(page: any, sample: Sample): Promise<void> {
  const line = `${cardSelectorOf(sample)} [data-testid="task-status-line"]`;
  await waitUntil(`the sentences on the card of ${sample.id}`, () => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(`${cardSelectorOf(sample)} [data-testid="card-todo"]`)}))`));
  const card = await readSentences(page, sample);
  const whole: string = await page.evaluate(textOf(cardSelectorOf(sample)));
  const leaked = [BOX_TEXT, FIX_TASK_ID.slice(0, 8), ...sample.expected].filter((part) => whole.includes(part));
  check(`${sample.id}: the card shows only that one thing waits and what to do`, card.what === CARD_WHAT && card.todo === CARD_TODO, `${card.what} ${card.todo}`);
  check(`${sample.id}: the two sentences take at most ${MAX_CARD_LINES} lines`, card.lines >= 1 && card.lines <= MAX_CARD_LINES, `${card.lines} lines`);
  check(`${sample.id}: the card has no file name, task id or original note`, isCardText(card) && leaked.length === 0, leaked.join(" | ") || whole.replaceAll(/\s*\n\s*/g, " | "));
  check(`${sample.id}: the card hides no part of that text`, await page.evaluate(`(() => { const line = document.querySelector(${JSON.stringify(line)}); return line.scrollHeight <= line.clientHeight + 1 || getComputedStyle(line).overflow === "visible"; })()`));
  check(`${sample.id}: the card still asks to confirm the setup`, (await page.evaluate(textOf(cardSelectorOf(sample)))).includes("Confirm"));
}

async function checkDetail(page: any, sample: Sample): Promise<void> {
  await page.evaluate(`document.querySelector(${JSON.stringify(cardSelectorOf(sample))}).click()`);
  await waitUntil("the task page", () => page.exists("task-needs-you"));
  const needsYou: string = await page.evaluate(textOf('[data-testid="task-needs-you"]'));
  check(`${sample.id}: the task page names the box, the reason and what to do`, [BOX_TEXT, ...sample.expected].every((part) => needsYou.includes(part)), needsYou.replaceAll(/\s*\n\s*/g, " | "));
  const reason: string = await page.evaluate(textOf('[data-testid="task-needs-you"] [data-testid="no-fix-reason"]'));
  check(`${sample.id}: the task page gives the reason and what to do`, sample.expected.every((part) => reason.includes(part)), reason);
  const boxes: string = await page.evaluate(textOf('[data-testid="task-needs-you"] [data-testid="setup-todos"]'));
  check(`${sample.id}: the open box is beside it, with its confirm button`, boxes.includes(BOX_TEXT) && boxes.includes("Confirm setup is done"), boxes.replaceAll("\n", " | "));
  await page.shoot(`${sample.shot}-detail`);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await waitUntil("the task page to close", async () => !(await page.exists("task-detail")));
}

await buildAppWhenOutdated();
await withIsolatedApp({ name: "open-box", projects: [{ id: SHOP, name: "shop" }], createState, environment: { AGENT_FLEET_GH: FAKE_GH }, shotsDir, viewport: VIEWPORT } as any, async ({ page, daemon }: any) => {
  await daemon("reviewPullRequestsNow");
  await page.click("tab-tasks");
  for (const sample of SAMPLES) {
    await checkCard(page, sample);
    await page.evaluate(`document.querySelector(${JSON.stringify(cardSelectorOf(sample))}).scrollIntoView({ block: "center" })`);
    await page.shoot(`${sample.shot}-card`);
  }
  for (const sample of SAMPLES) await checkDetail(page, sample);
});
console.log(`Screenshots: ${shotsDir}`);
console.log(failures === 0 ? "PASS" : `FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
