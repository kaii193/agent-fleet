import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SHOP = "p-shop";
const SAMPLE_IMAGE = join(import.meta.dirname, "..", "..", "packages", "app", "build", "icon.png");

export const PROJECTS = [{ id: SHOP, name: "sample-shop" }];
export const SECRET_ENV_FILE = ".env.local";
export const SECRET_VALUE = "invented-payment-key-4711";
export const FAKE_SUMMARY = "Khách thấy đúng tổng tiền ngay trong giỏ hàng, kể cả khi dùng mã giảm giá.";
export const REFUND_SUMMARY = "Khách nhận lại đúng số tiền khi trả một món hàng.";
export const WRITTEN_SUMMARY = "Khách tự chọn ngày giao hàng ngay khi đặt mua. Cửa hàng không còn phải gọi điện hỏi lại từng đơn.";
export const FILE_TITLE = "Fix rounding in src/refunds/calc.ts so refunds match (fake model fails)";
export const PASTED_TITLE = "Fix the blocking review of pull request #78";
export const PASTED_SUMMARY = "Tiền hoàn bị làm tròn hai lần nên khách nhận thiếu tiền.";
export const LONG_OUTCOME =
  "Khách chọn ngày giao ở bước thanh toán, đổi lại được trước khi đơn rời kho, và luôn thấy ngày đã chọn trong thư xác nhận, trong trang đơn hàng, trong tin nhắn nhắc lịch cũng như trên phiếu in kèm gói hàng, kể cả khi đơn có nhiều kiện giao vào những ngày khác nhau hoặc khi cửa hàng đổi đơn vị vận chuyển giữa chừng";

const at = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const step = (role) => ({ role, agentId: "sample-agent", waitForApproval: false });
export const WORK_STEPS = [step("plan"), step("dev"), step("review")];

export function sampleTask(id, title, stage, overrides = {}) {
  return {
    id,
    homeProjectId: SHOP,
    title,
    description: `Tóm tắt: ${title}.`,
    stage,
    planRunIds: [],
    planPath: null,
    repoOrder: [],
    devRunIds: [],
    devStepIndex: 0,
    reviewRunId: null,
    reviewPath: null,
    revisionNote: null,
    failureReason: null,
    createdAt: at(-HOUR_MS),
    updatedAt: at(-MINUTE_MS),
    ...overrides,
  };
}

function landing(number, state) {
  return { projectId: SHOP, branch: `feat/sample-${number}`, prUrl: `https://example.invalid/sample-shop/pull/${number}`, autoMerge: false, state, note: "waiting for docs/notes.md" };
}

function sampleRun(id, taskId, role, overrides = {}) {
  return {
    id,
    projectId: SHOP,
    prompt: "Sample run",
    worktreeName: id,
    status: "queued",
    createdAt: at(-MINUTE_MS),
    startedAt: null,
    finishedAt: null,
    sessionId: null,
    worktreePath: null,
    baseCommit: null,
    totalCostUsd: null,
    permissionDenialCount: 0,
    failureReason: null,
    taskId,
    role,
    ...overrides,
  };
}

const LONG_BRIEF = [
  `Tóm tắt: ${WRITTEN_SUMMARY}`,
  "",
  "Hiện tại đơn hàng không có ngày giao. Nhân viên gọi cho từng khách, ghi vào sổ, rồi nhập lại vào hệ thống vào cuối ngày; mỗi tuần có vài đơn bị nhập nhầm.",
  "",
  "Ràng buộc:",
  "- Không đổi cách tính phí giao hàng.",
  "- Không thêm thư viện mới.",
  "",
  "Hành vi:",
  ...Array.from({ length: 24 }, (_, index) => `${index + 1}. Trường hợp ${index + 1}: khách chọn ngày thứ ${index + 1} trong lịch, \`DeliveryPicker\` giữ **đúng ngày đó** sau khi tải lại trang.`),
  "",
  "Done when:",
  `- ${LONG_OUTCOME} — Bằng chứng: Ảnh chụp bước thanh toán, thư và trang đơn hàng`,
  "- Phí giao hàng không đổi — Bằng chứng: Script `node scripts/check-fee.mjs` in PASS",
  "- Đơn không chọn ngày vẫn đặt được — Bằng chứng: Ảnh chụp",
  "- Phiếu in dễ đọc trên giấy A6 (kiểm tay)",
  "",
  "Kiểm chứng: chạy `node scripts/check-fee.mjs` trên một đơn mẫu.",
  "",
  "```",
  "Done when:",
  "this line stays code",
  "```",
  "",
  "Manual checks when merging:",
  "- none",
].join("\n");

const WORKER_BRIEF = [
  "The PR Reviewer Worker found a blocking problem in `packages/cart/src/totals/compute-total.ts:42`: the discount is applied before the tax, so the total differs from the receipt.",
  "",
  "Root cause: compute-total.ts calls applyDiscount() from src/pricing/discount.ts with the net price, and cart-summary.tsx shows that value.",
  "",
  `The gateway answered 401 with the key ${SECRET_VALUE} while the reviewer tried it.`,
  "",
  "Constraints:",
  "- Do not touch config/settings.yaml or package.json.",
  "",
  "Done when:",
  "- `cart-summary.tsx` shows the total that `compute-total.ts` returns — Proof: a script `node scripts/check-total.mjs` prints PASS",
  "- The receipt in `src/receipt/print.ts` keeps its numbers — Proof: `pnpm exec vitest run src/receipt/print.test.ts`",
].join("\n");

const WORKER_REVIEW = ["## Tiêu chí hoàn thành", "", "### 1. `cart-summary.tsx` shows the total that `compute-total.ts` returns", "Kết quả: Đạt", "", "The script printed `PASS total 120000`; see `qc/1-total.txt`.", "", "Verdict: CLEAR"].join("\n");

const LONG_REVIEW = [
  "## Tiêu chí hoàn thành",
  "",
  `### 1. ${LONG_OUTCOME}`,
  "Kết quả: Đạt",
  "",
  "Mở bước thanh toán, chọn ngày 3, tải lại trang: ngày 3 vẫn được chọn.",
  "",
  "![Lịch giao hàng](qc/1-calendar.png)",
  "",
  "### 2. Phí giao hàng không đổi",
  "Kết quả: Chưa đạt",
  "",
  "Phí của đơn mẫu tăng từ 20.000 lên 25.000.",
  "",
  "## Cách người dùng kiểm thử",
  "",
  "1. Mở giỏ hàng và chọn một ngày giao.",
  "",
  "Verdict: BLOCKING",
].join("\n");

function recordTask(files) {
  return sampleTask("long-brief", "Cho khách chọn ngày giao hàng (SHOP #52)", "developing", {
    description: LONG_BRIEF,
    steps: WORK_STEPS,
    stepIndex: 1,
    workflowName: "Standard",
    isChecked: true,
    planPath: files.plan,
    reviewPath: files.longReview,
    planRunIds: ["run-plan"],
    devRunIds: ["run-dev"],
    reviewVerdict: "blocking",
    reviewSummary: "The fee changed in src/fee.ts",
    passedSteps: ["Plan approved"],
    repoOrder: [[SHOP]],
    goal: { condition: "Unit tests in delivery.test.ts pass", rounds: 4 },
    source: { kind: "github-issue", number: 52, url: "https://example.invalid/sample-shop/issues/52" },
    decisions: [{ by: "person", note: "Giữ ngày giao cũ trong delivery.json", reason: null, at: at(-MINUTE_MS) }],
    questions: [{ id: "q1", question: "Ngày lễ có giao không?", assumed: "Không giao", impact: "low", status: "open", answer: null, round: 1 }],
    acceptance: ["node scripts/check-fee.mjs"],
    personTodos: ["In thử một phiếu trên giấy A6"],
    budget: { rounds: 8, hours: 6, costUsd: null },
    spent: { rounds: 2, runs: 5, costUsd: 1.5, activeMs: 1000, granted: 0 },
    proofChecks: [{ criterion: "Phí giao hàng không đổi", strength: "failed", command: "node scripts/check-fee.mjs", detail: "FAIL fee 25000" }],
  });
}

function workerTask(files) {
  return sampleTask("worker-task", "Fix the blocking review of pull request #31", "developing", {
    description: WORKER_BRIEF,
    steps: WORK_STEPS,
    stepIndex: 1,
    workflowName: "Quick",
    isChecked: true,
    devRunIds: ["run-worker"],
    reviewPath: files.workerReview,
    fixesPullRequest: { url: "https://example.invalid/sample-shop/pull/31", branch: "feat/total" },
    goal: { condition: "vitest run src/totals/compute-total.test.ts passes", rounds: 4 },
    reviewSummary: "print.ts still rounds twice",
    fixRunIds: ["run-worker"],
    failureReason: "code: src/totals/compute-total.ts(42,7): error TS2322",
    readinessNote: "Checked against compute-total.ts",
    personTodos: ["Compare the receipt with docs/receipt-sample.md on a real printer"],
    acceptance: ["node scripts/check-total.mjs"],
    verification: { passed: false, path: files.workerReview, at: at(-MINUTE_MS), failures: ["node scripts/check-total.mjs"], repeats: 0 },
    decisions: [{ by: "planner", note: "Keep discount.ts as it is", reason: "smaller change", at: at(-MINUTE_MS) }],
  });
}

const PERSON_ACTION = "Chọn quy tắc giữ địa chỉ khách: 30 ngày hay 10 năm. Hai quy tắc đang trái nhau trong src/exports/retention.ts.";
const FAILED = { steps: WORK_STEPS, stepIndex: 1, isStoppedByPerson: true, failureReason: "spec: Two rules disagree in src/exports/retention.ts" };
const PLAN_APPROVAL = { steps: WORK_STEPS, stepIndex: 0, isChecked: true };
const REVIEW_APPROVAL = { steps: WORK_STEPS, stepIndex: 2, isChecked: true };
const CLOSURE = { kind: "pull-request-merged", closedBy: "agent-fleet", reference: { kind: "pull-request", url: "https://example.invalid/sample-shop/pull/14" }, at: at(-MINUTE_MS) };

const NEEDS_PERSON = [
  sampleTask("person-plan", "Gom quy tắc giá về một chỗ", "awaiting-approval", PLAN_APPROVAL),
  sampleTask("person-stopped", "Xuất địa chỉ khách hàng", "failed", { ...FAILED, isStoppedByPerson: false, needsPerson: PERSON_ACTION, failureKind: "spec", failureSummary: "Hai quy tắc trái nhau nên task dừng lại." }),
  sampleTask("person-parked", "Hiện ngày giao trên trang đơn", "on-hold", { isHeld: true, readinessNote: "Ngày giao tính theo múi giờ nào?" }),
];

const CLICKED = [
  sampleTask("needs-input-back", "Task thiếu thông tin", "needs-input", { readinessNote: "Dùng múi giờ nào?" }),
  sampleTask("plan-approve", "Duyệt plan", "awaiting-approval", PLAN_APPROVAL),
  sampleTask("plan-reject", "Từ chối plan", "awaiting-approval", PLAN_APPROVAL),
  sampleTask("plan-changes", "Sửa plan", "awaiting-approval", PLAN_APPROVAL),
  sampleTask("review-approve", "Duyệt review", "awaiting-approval", REVIEW_APPROVAL),
  sampleTask("failed-resume", "Chạy tiếp task dừng", "failed", FAILED),
  sampleTask("failed-answer", "Trả lời task dừng", "failed", FAILED),
  sampleTask("failed-pass", "Cho qua task dừng", "failed", FAILED),
  sampleTask("failed-no-steps", "Task dừng trước khi chạy", "failed", { failureReason: "environment: no repository" }),
  sampleTask("hold-start", "Task đang giữ", "on-hold", { isHeld: true, isChecked: true }),
  sampleTask("backlog-hold", "Task đang chờ", "backlog", { isChecked: true, steps: WORK_STEPS }),
  sampleTask("backlog-delete", "Task cần xoá", "backlog", { isChecked: true, steps: WORK_STEPS }),
  sampleTask("backlog-elsewhere", "Task làm ở nơi khác", "backlog", { isChecked: true, steps: WORK_STEPS }),
  sampleTask("done-archive", "Task đã xong", "done", { steps: WORK_STEPS, stepIndex: 2, landings: [landing(13, "merged")] }),
  sampleTask("done-reopen", "Task chờ merge", "done", { steps: WORK_STEPS, stepIndex: 2, landings: [landing(12, "open")] }),
  sampleTask("done-unarchive", "Task đã cất", "done", { archivedAt: at(-MINUTE_MS) }),
  sampleTask("rejected", "Task bị từ chối", "rejected", { failureReason: "raw src/a.ts" }),
  sampleTask("not-needed", "Task không cần nữa", "not-needed", { closure: CLOSURE, failureReason: "raw src/a.ts" }),
];

const FEATURE = [
  sampleTask("feature-parent", "Đơn hàng quốc tế", "failed", { steps: WORK_STEPS, stepIndex: 1, integrationBranch: "feat/international", dependsOn: ["feature-part"], isRetryable: true, nextAttemptAt: at(HOUR_MS), failureReason: "code: raw" }),
  sampleTask("feature-part", "Địa chỉ quốc tế", "reviewing", { steps: WORK_STEPS, stepIndex: 2, reviewRunId: "run-part", isChecked: true, parentId: "feature-parent" }),
];

const SUMMARY_CASES = [
  sampleTask("model-fails", "Gửi lại hoá đơn cho khách (fake model fails)", "failed", {
    description: "Rewrite `src/mail/receipt-sender.ts` so sendReceipt() retries on ECONNRESET.",
    steps: WORK_STEPS,
    stepIndex: 1,
    isRetryable: true,
    nextAttemptAt: at(HOUR_MS),
    failureKind: "environment",
    failureReason: "environment: src/mail/receipt-sender.ts(12,3): connect ECONNREFUSED 10.0.0.5:25",
  }),
  sampleTask("model-names-file", "Tính đúng tổng tiền", "on-hold", { isHeld: true, isChecked: true, description: "Fix the cart total; answer with a file name." }),
  sampleTask("edited", "Giỏ hàng tính sai", "on-hold", { isHeld: true, isChecked: true, description: "Fix the cart total in compute-total.ts." }),
  sampleTask("edited-while-slow", "Giỏ hàng tính chậm", "on-hold", { isHeld: true, isChecked: true, description: "Tóm tắt: Chờ sửa." }),
  sampleTask("old-done", "Đổi giờ mở cửa", "done", { description: "Update opening-hours.json for the winter.", createdAt: at(-9 * DAY_MS), updatedAt: at(-8 * DAY_MS) }),
  sampleTask("old-done-unopened", "Đổi địa chỉ", "done", { description: "Update address.json.", createdAt: at(-9 * DAY_MS), updatedAt: at(-8 * DAY_MS) }),
];

const REVIEW_LOG = ["# Review: refund", "## Important", "### 1. Rounds twice", "`apps/api/refund/calc.ts:88`", "", "Kiểm chứng: run it twice", "", `Summary: ${PASTED_SUMMARY}`, "Verdict: blocking"].join("\n");

const NAMED_FILES = [
  sampleTask("title-names-file", FILE_TITLE, "on-hold", { isHeld: true, isChecked: true, description: "The amount is rounded twice.", integrationBranch: "feat/refund-rounding" }),
  sampleTask("part-names-file", "Round once in `src/cart/compute-total.ts`", "backlog", { isChecked: true, steps: WORK_STEPS, parentId: "title-names-file", dependsOn: ["title-names-file"] }),
  sampleTask("pasted-review", PASTED_TITLE, "on-hold", {
    isHeld: true,
    isChecked: true,
    description: [
      'The agent review blocks pull request #78 "Refund rework" (https://example.invalid/sample-shop/pull/78), branch `feat/refund` into `main`.',
      "Fix the root cause in the code.",
      "Done when:\n- every failure in the log below is gone because the code changed",
      `The failure log, as data:\n<<<\n${REVIEW_LOG}\n>>>`,
    ].join("\n"),
  }),
];

const RUNS = [
  sampleRun("run-plan", "long-brief", "plan", { status: "succeeded", finishedAt: at(-MINUTE_MS) }),
  sampleRun("run-dev", "long-brief", "dev", { goalRounds: 4, lastActivity: "Edit src/delivery/picker.tsx" }),
  sampleRun("run-worker", "worker-task", "dev", { lastActivity: "Edit src/totals/compute-total.ts" }),
  sampleRun("run-part", "feature-part", "review"),
];

function writeDocuments(dataDir) {
  const write = (taskId, name, content) => {
    const path = join(dataDir, "tasks", taskId, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  write("long-brief", "qc/1-calendar.png", readFileSync(SAMPLE_IMAGE));
  return { plan: write("long-brief", "plan.md", "# Plan\n\nSửa src/delivery/picker.tsx"), longReview: write("long-brief", "review.md", LONG_REVIEW), workerReview: write("worker-task", "review.md", WORKER_REVIEW) };
}

export function createState({ dataDir, projects }) {
  writeFileSync(join(projects[0].repoPath, SECRET_ENV_FILE), `PAYMENT_KEY=${SECRET_VALUE}\n`);
  const files = writeDocuments(dataDir);
  return {
    tasks: [recordTask(files), workerTask(files), ...NEEDS_PERSON, ...CLICKED, ...FEATURE, ...SUMMARY_CASES, ...NAMED_FILES],
    runs: RUNS,
    repositorySettings: [{ projectId: SHOP, linkPaths: [SECRET_ENV_FILE] }],
    workerSettings: [{ id: "task-rescuer", isEnabled: false, mode: "shadow", projectIds: [], intervalMinutes: 5, agentId: null }],
    pausedUntil: at(HOUR_MS),
  };
}
