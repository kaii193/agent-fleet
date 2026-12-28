import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { DEFAULT_ANTI_STUCK, suspectTodoOf } from "../../packages/shared/src/index.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { commitFiles, openPullRequestWith, SHOP, TEST_COMMAND, workerSettingsOf } from "./fix-task-ready-fleet.ts";
import { bodyWithBoxes, createFakeRepository, FAILING_CI, FAKE_GH, PASSING_CI, PENDING_CI, pullRequestIn, SETUP_KEY, urlOf, type Check, type FakeRepository, type LedgerPullRequest } from "./setup-gate-samples.ts";

const VIEWPORT = { width: 1500, height: 1000 };
const TALL_VIEWPORT = { width: 1500, height: 1500 };
const ANIMATION_MS = 400;
const CONFIRM = "Confirm setup is done";
const FIX_HINT = "Agent Fleet is fixing these pull requests. You do not have to do anything.";
const BEING_FIXED = "Pull request open, Agent Fleet is fixing it.";
const HELD_AT_INTAKE = "Resolve conflicts of PR #6";

const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// Stands in for Claude: the intake answers, except for one task; a review and a developer keep
// working for as long as the hold file exists; every other call fails, so the standard texts are used.
const FAKE_CLAUDE = `import { existsSync } from "node:fs";
import { basename } from "node:path";
import { text } from "node:stream/consumers";
const prompt = await text(process.stdin);
if (!process.argv.includes("stream-json")) process.exit(1);
const emit = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
emit({ type: "system", subtype: "init", session_id: "fake-" + process.pid, cwd: process.cwd(), model: "fake" });
const isIntake = basename(process.cwd()).startsWith("supervise") && !prompt.includes(${JSON.stringify(HELD_AT_INTAKE)});
while (!isIntake && existsSync(process.env.AGENT_FLEET_FAKE_HOLD)) await new Promise((done) => setTimeout(done, 200));
emit({ type: "result", subtype: "success", is_error: false, session_id: "fake-" + process.pid, num_turns: 1, total_cost_usd: 0, result: "Risk: low\\nCommit: fix(shop): repair the shop\\nIssue: not-required\\nReasons: small" });
`;

interface Sample {
  id: string;
  number: number;
  title: string;
  state: string;
  boxes?: string[];
  oldTest?: boolean;
  ledger?: Partial<LedgerPullRequest>;
  // The end of an agent review the daemon already knows about.
  review?: Partial<PullRequestReview>;
  column: string;
  group: string;
  hasButton: boolean;
}

const oldTestLineOf = (number: number) => `shop: \`test/part-${number}.test.mjs\` (existing test changed)`;
const REVIEWED: Partial<PullRequestReview> = { reviewVerdict: "clear", reviewSummary: "Không có lỗi chặn." };
const SAMPLES: Sample[] = [
  { id: "test-ci", number: 1, title: "Thêm ca test cho giỏ hàng", state: "old test, CI running", oldTest: true, ledger: { checks: PENDING_CI }, column: "finished", group: "waiting-merge", hasButton: false },
  { id: "setup-ci", number: 2, title: "Hiện bản đồ cửa hàng", state: "real setup, CI running", boxes: [SETUP_KEY], ledger: { checks: PENDING_CI }, column: "needs-you", group: "setup", hasButton: true },
  { id: "test-review", number: 3, title: "Thêm ca test cho giá", state: "old test, agent review running", oldTest: true, ledger: { checks: PASSING_CI }, column: "finished", group: "waiting-merge", hasButton: false },
  { id: "setup-review", number: 4, title: "Gửi thư cho khách", state: "real setup, agent review running", boxes: [SETUP_KEY], ledger: { checks: PASSING_CI }, column: "needs-you", group: "setup", hasButton: true },
  { id: "test-fix", number: 5, title: "Thêm ca test cho đơn", state: "old test, failing CI being fixed", oldTest: true, ledger: { checks: FAILING_CI }, column: "waiting", group: "waiting-fix", hasButton: false },
  { id: "conflict", number: 6, title: "Lọc đơn theo ngày", state: "conflict being fixed", ledger: { mergeable: "CONFLICTING" }, column: "waiting", group: "waiting-fix", hasButton: false },
  { id: "blocked", number: 7, title: "Tính phí giao hàng", state: "blocked by the review, being fixed", ledger: { checks: PASSING_CI }, review: { reviewVerdict: "blocking", reviewSummary: "Phí âm khi đơn rỗng." }, column: "waiting", group: "waiting-fix", hasButton: false },
  { id: "test-open", number: 8, title: "Thêm ca test cho kho", state: "old test, review ended without confirming it", oldTest: true, ledger: { checks: PASSING_CI }, review: REVIEWED, column: "needs-you", group: "setup", hasButton: true },
  { id: "nothing", number: 9, title: "Đổi màu nút", state: "manual section says Không có.", boxes: ["Không có."], ledger: { checks: PASSING_CI }, review: REVIEWED, column: "finished", group: "done", hasButton: false },
];
const NEEDING_YOU = SAMPLES.filter(({ column }) => column === "needs-you").length;

let shop: FakeRepository;

function reviewOf({ number, title, boxes = [], review }: Sample, headSha: string): PullRequestReview[] {
  if (!review) return [];
  return [{ id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title, url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: boxes, manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: null, reviewPath: null, reviewError: null, decision: "waiting", reasons: [], checkedAt: new Date().toISOString(), ...review }];
}

function taskOf({ id, number, title, oldTest }: Sample): Task {
  const at = new Date().toISOString();
  const criterion = "Khách thấy tổng tiền — Proof: `node --test`";
  return makeTask({ id, homeProjectId: SHOP, title, stage: "done", criteria: [criterion], reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, proofChecks: [{ criterion, strength: "rerun", command: "node --test", detail: "" }], suspectChanges: oldTest ? [oldTestLineOf(number)] : [], landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] });
}

function createState({ work, dataDir }: { work: string; dataDir: string }): object {
  shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  const tests = SAMPLES.filter(({ oldTest }) => oldTest).map(({ number }) => [`test/part-${number}.test.mjs`, "// old\n"]);
  commitFiles(shop, "main", { "test/shop.test.mjs": 'import { test } from "node:test";\ntest("opens", () => undefined);\n', ...Object.fromEntries(tests) }, "add the tests");
  const reviews = SAMPLES.flatMap((sample) => {
    const { number, title, boxes = [], oldTest, ledger } = sample;
    const files = oldTest ? { [`test/part-${number}.test.mjs`]: "// old\n// new\n" } : { [`src/part-${number}.mjs`]: "export {};\n" };
    const shown = [...boxes, ...(oldTest ? [suspectTodoOf(oldTestLineOf(number))] : [])];
    return reviewOf({ ...sample, boxes: shown }, openPullRequestWith(shop, number, title, files, ledger, shown.length > 0 ? bodyWithBoxes(shown) : undefined));
  });
  writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(reviews));
  const agent = { model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: ["*"] };
  return {
    runs: [],
    tasks: SAMPLES.map(taskOf),
    agents: [{ ...agent, id: "supervisor", name: "Supervisor", role: "supervise" }, { ...agent, id: "dev", name: "Dev", role: "dev", projectIds: [SHOP] }, { ...agent, id: "reviewer", name: "Reviewer", role: "review" }],
    workflows: [{ id: "quick", name: "Quick", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }] }],
    repositorySettings: [{ projectId: SHOP, linkPaths: [], setupCommands: [], gates: [TEST_COMMAND], reviewRounds: 20, landing: "pr-auto-merge", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", antiStuck: DEFAULT_ANTI_STUCK }],
    workerSettings: [workerSettingsOf("pr-reviewer", true), { ...workerSettingsOf("task-rescuer", true), projectIds: [] }],
  };
}

interface Page {
  evaluate: (expression: string) => Promise<any>;
  exists: (testId: string) => Promise<boolean>;
  text: (testId: string) => Promise<string | null>;
  click: (testId: string) => Promise<void>;
  press: (key: string, code: number) => Promise<void>;
  shoot: (name: string) => Promise<void>;
  resize: (width: number, height: number, theme: "light" | "dark") => Promise<void>;
}

interface AppSession {
  page: Page;
  daemon: (method: string, params?: object) => Promise<any>;
}

const buttonsIn = (selector: string) => `[...document.querySelectorAll('${selector} button, ${selector} [role="button"]')].map((button) => button.textContent.trim()).filter(Boolean)`;
const placeOf = (page: Page, taskId: string): Promise<{ column: string; group: string; buttons: string[] } | null> =>
  page.evaluate(`(() => {
    const card = document.querySelector('[data-testid="task-item"][data-task-id="${taskId}"]');
    if (!card) return null;
    const nameOf = (selector, start) => card.closest(selector).dataset.testid.replace(start, "");
    return { column: nameOf(".task-column", "task-column-"), group: nameOf(".task-group", "task-group-"), buttons: ${buttonsIn(`[data-testid="task-item"][data-task-id="${taskId}"]`)} };
  })()`);

async function readDetail(page: Page, taskId: string, shotName: string | null): Promise<{ buttons: string[]; endReason: string | null }> {
  await page.evaluate(`document.querySelector('[data-testid="task-item"][data-task-id="${taskId}"]').click()`);
  await waitUntil(`the detail of ${taskId}`, () => page.exists("task-detail"));
  await sleep(ANIMATION_MS);
  const buttons = await page.evaluate(buttonsIn('[data-testid="task-detail"]'));
  const endReason = await page.text("task-end-reason");
  if (shotName) await page.shoot(shotName);
  await page.evaluate(`document.querySelector('[data-testid="task-detail"]').parentElement.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
  await waitUntil("the detail to close", async () => !(await page.exists("task-detail")));
  return { buttons, endReason };
}

const SHOTS: Record<string, string> = { "test-ci": "8-detail-old-test-ci-running", "setup-ci": "8-detail-real-setup-ci-running", "test-fix": "8-detail-old-test-being-fixed" };

async function checkPlaces(page: Page): Promise<void> {
  for (const { id, number, state, column, group, hasButton } of SAMPLES) {
    const place = await placeOf(page, id);
    const { buttons: onDetail, endReason } = await readDetail(page, id, SHOTS[id] ?? null);
    const isPlaced = place?.column === column && place.group === group;
    const areButtonsRight = place?.buttons.includes(CONFIRM) === hasButton && onDetail.includes(CONFIRM) === hasButton;
    check(`#${number} ${state}: column ${column}, group ${group}, ${hasButton ? "with" : "without"} "${CONFIRM}"`, isPlaced && areButtonsRight, `column=${place?.column} group=${place?.group}; buttons on the card: ${place?.buttons.join(", ") || "none"}; buttons on the detail page: ${onDetail.join(", ")}`);
    if (group === "waiting-fix") check(`#${number} its detail page says it is being fixed`, endReason === BEING_FIXED, `page="${endReason}"`);
  }
}

async function checkFixTasks({ page, daemon }: AppSession): Promise<void> {
  const fixTasks: Task[] = (await daemon("listTasks")).filter((task: Task) => task.fixesPullRequest);
  for (const task of fixTasks) {
    const expected = task.title.startsWith(HELD_AT_INTAKE) ? "waiting-fix" : "developing";
    const place = await placeOf(page, task.id);
    check(`the worker's fix task "${task.title}" while ${expected === "developing" ? "an agent works on it" : "it is being checked"}: group ${expected}`, place?.group === expected && !place.buttons.includes(CONFIRM), `stage=${task.stage} column=${place?.column} group=${place?.group}`);
  }
  check("one fix task for each problem: failing CI, conflict, blocking review", fixTasks.length === 3, `fix tasks=${fixTasks.length}`);
}

async function checkCounts(page: Page): Promise<void> {
  const inNeedsYou: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="task-column-needs-you"] [data-testid="task-item"]')].map((card) => card.dataset.taskId)`);
  const count = await page.text("needs-you-count");
  check("the header counts only the real work, not what is being fixed", count === `${NEEDING_YOU} things need you` && inNeedsYou.length === NEEDING_YOU, `header="${count}" cards in Needs you: ${inNeedsYou.join(", ")}`);
  const hint = await page.text("task-group-hint-waiting-fix");
  const title = await page.evaluate(`document.querySelector('[data-testid="task-group-waiting-fix"] .task-group-head').textContent`);
  check("the group says that nobody has to act", hint === FIX_HINT && String(title).startsWith("Waiting for fix"), `group="${title}" hint="${hint}"`);
}

async function checkApp(session: AppSession): Promise<void> {
  const { page, daemon } = session;
  await page.click("tab-tasks");
  await daemon("reviewPullRequestsNow");
  const isSettled = async () => {
    const tasks: Task[] = await daemon("listTasks");
    const fixTasks = tasks.filter((task) => task.fixesPullRequest);
    return fixTasks.length === 3 && fixTasks.every((task) => (task.title.startsWith(HELD_AT_INTAKE) ? task.stage === "checking" : task.stage === "developing"));
  };
  await waitUntil("the fix tasks to be checked or worked on", isSettled, 90_000, 500);
  const reviews: PullRequestReview[] = await daemon("listPullRequestReviews");
  for (const { number, state, decision, reasons } of reviews.map((review) => ({ ...review, state: SAMPLES.find((sample) => sample.number === review.number)?.state })).sort((left, right) => left.number - right.number)) console.log(`  the daemon says of #${number} (${state}): ${decision} — ${reasons[0] ?? ""}`);
  await waitUntil("the board to show it", async () => (await placeOf(page, "nothing"))?.group === "done" && (await placeOf(page, "blocked"))?.group === "waiting-fix");
  await page.resize(TALL_VIEWPORT.width, TALL_VIEWPORT.height, "light");
  await page.shoot("11-board");
  await page.resize(VIEWPORT.width, VIEWPORT.height, "light");
  await checkPlaces(page);
  await checkFixTasks(session);
  await checkCounts(page);
  check("#9 with \"Không có.\" was merged by the worker", pullRequestIn(shop, 9).state === "MERGED", `GitHub=${pullRequestIn(shop, 9).state}`);
}

const fakeDir = mkdtempSync(join(tmpdir(), "agent-fleet-fake-claude-"));
const shotsDir = resolve(process.argv[2] ?? join(tmpdir(), "agent-fleet-needs-you-only-shots"));
const holdFile = join(fakeDir, "hold");
const executable = join(fakeDir, "fake-claude.mjs");
mkdirSync(shotsDir, { recursive: true });
writeFileSync(holdFile, "");
writeFileSync(executable, FAKE_CLAUDE);
const environment = { AGENT_FLEET_GH: FAKE_GH, AGENT_FLEET_CLAUDE: executable, AGENT_FLEET_FAKE_HOLD: holdFile, AGENT_FLEET_MAX_CONCURRENT: "12", AGENT_FLEET_AUTO_GATHER: "0" };
try {
  await buildAppWhenOutdated();
  await withIsolatedApp({ name: "needs-you-only", projects: [{ id: SHOP, name: "shop" }], createState, environment, shotsDir, viewport: VIEWPORT }, async (session: AppSession) => {
    try {
      await checkApp(session);
    } finally {
      rmSync(holdFile);
    }
  });
} catch (error) {
  check("the check ran to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await deleteTemporaryFolder(fakeDir);
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed; screenshots in ${shotsDir}`);
console.log(results.every(Boolean) ? "PASS" : "FAIL");
process.exit(results.every(Boolean) ? 0 : 1);
