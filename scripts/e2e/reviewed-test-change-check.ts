import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { filesNamedIn } from "../../packages/daemon/src/handover-gate.ts";
import { TEST_CHANGE_RULES } from "../../packages/daemon/src/pr-reviewer.ts";
import { suspectChangesOf } from "../../packages/daemon/src/suspect-changes.ts";
import { suspectTodoOf } from "../../packages/shared/src/index.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { cardOf, commitFiles, openPullRequestWith, SHOP, waitFor, workerSettingsOf } from "./fix-task-ready-fleet.ts";
import { createShop, fixTasksOf, mergeAsPerson, newScript, openFleet, poll, reviewOf, stopFixTasks, writeStartState, type ReviewFleet } from "./review-stop-fleet.ts";
import { bodyWithBoxes, changePullRequest, FAILING_CI, FAKE_GH, ghCallsOf, git, PASSING_CI, PENDING_CI, pullRequestIn, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";

process.env.AGENT_FLEET_GH = FAKE_GH;

const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const show = (title: string, text: string) => console.log(`--- ${title} ---\n${text}\n---`);

const CONFIRMED = 1;
const UNCONFIRMED = 2;
const OLD_COMMIT = 3;
const FIXED_ELSEWHERE = 9;
const STOPPED_BY_PERSON = 10;
const STILL_FAILING = 11;
const THE_FIX = 20;
const WHOLE_SUITE = 38;
const WITHOUT_CI = 39;
const NOTHING_TO_DO = new Map([[12, "Không có."], [13, "Không"], [14, "None"], [15, "N/A"]]);
const CRITERION = "Khách thấy tổng tiền — Proof: `node --test`";
const MANUAL_CRITERION = "Trang giỏ hàng nhìn đúng (kiểm tay)";
const NEEDS_YOU = new Set(["setup", "pull-request", "decide", "rescue-gave-up"]);

const oldTestOf = (number: number, name = "cart") => `test/${name}-${number}.test.mjs`;
const testText = (cases: number) => Array.from({ length: cases }, (_, index) => `test("case ${index + 1}", () => assert.equal(1, 1));\n`).join("");
const TEST_HEAD = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n';

interface Sample {
  number: number;
  title: string;
  files: Record<string, string | null>;
  task?: Partial<Task>;
}

const addsCase = (...paths: string[]) => Object.fromEntries(paths.map((path) => [path, `${TEST_HEAD}${testText(2)}`]));
const TEST_CHANGES: Sample[] = [
  { number: CONFIRMED, title: "Thêm ca cho giỏ hàng", files: addsCase(oldTestOf(1), oldTestOf(1, "price")) },
  { number: UNCONFIRMED, title: "Thêm ca cho giá", files: addsCase(oldTestOf(2), oldTestOf(2, "price")) },
  { number: OLD_COMMIT, title: "Thêm ca cho đơn", files: addsCase(oldTestOf(3)) },
  { number: WHOLE_SUITE, title: "Thêm ca, chạy cả bộ test", files: addsCase(oldTestOf(WHOLE_SUITE)), task: { acceptance: ["pnpm test", "pnpm exec vitest run"] } },
];
// The same test, picked in each way a runner accepts.
const ACCEPTANCE_FORMS: Array<[number: number, commandOf: (number: number) => string]> = [
  [31, (number) => `pnpm exec vitest run cart-${number}`],
  [32, (number) => `pnpm exec vitest run test/cart-${number}`],
  [33, (number) => `pnpm exec vitest run test/cart-${number}.test`],
  [34, (number) => `pnpm exec vitest run ${oldTestOf(number)}:12`],
  [35, (number) => `pnpm nx test web --testPathPatterns=cart-${number}`],
  [36, (number) => `pnpm nx test web --run cart-${number}`],
  [37, (number) => `node --test "test/**/cart-${number}*.mjs"`],
];
const PERSON_ONLY: Array<Sample & { what: string; reason: string }> = [
  { number: 4, what: "a test file was deleted", reason: "xoá 1 file test cũ", title: "Xoá test cũ", files: { [oldTestOf(4)]: null } },
  { number: 5, what: "a test config changed", reason: "sửa 1 file cấu hình CI hoặc test", title: "Sửa cấu hình test", files: { "vitest.config.mjs": "export default { retry: 3 };\n" } },
  { number: 41, what: "the end-to-end test config test/jest-e2e.json changed", reason: "sửa 1 file cấu hình CI hoặc test", title: "Sửa cấu hình jest", files: { "test/jest-e2e.json": '{ "testRegex": ".e2e-spec.ts$", "bail": 1 }\n' } },
  { number: 42, what: "the test config e2e/playwright.ci.config.ts changed", reason: "sửa 1 file cấu hình CI hoặc test", title: "Sửa cấu hình playwright", files: { "e2e/playwright.ci.config.ts": "export default { retries: 3 };\n" } },
  { number: 43, what: "an old test was renamed to .bak in its folder", reason: "xoá 1 file test cũ", title: "Đổi tên test cũ", files: { [oldTestOf(43)]: null, [`${oldTestOf(43)}.bak`]: `${TEST_HEAD}${testText(1)}` } },
  { number: 44, what: "a snapshot changed", reason: "sửa 1 file hỗ trợ test", title: "Sửa snapshot", files: { "test/__snapshots__/cart.snap": "total: 0\n" } },
  { number: 45, what: "the sample data of a test changed", reason: "sửa 1 file hỗ trợ test", title: "Sửa dữ liệu mẫu", files: { "test/fixtures/cart.json": "{}\n" } },
  { number: 6, what: "a file its acceptance command runs changed", reason: "sửa 1 file do lệnh nghiệm thu chạy", title: "Sửa test nghiệm thu", files: addsCase(oldTestOf(6)), task: { acceptance: [`node --test ${oldTestOf(6)}`] } },
  ...ACCEPTANCE_FORMS.map(([number, commandOf]): (typeof PERSON_ONLY)[number] => ({ number, what: `the acceptance command \`${commandOf(number)}\` runs the changed test`, reason: "sửa 1 file do lệnh nghiệm thu chạy", title: `Sửa test nghiệm thu ${number}`, files: addsCase(oldTestOf(number)), task: { acceptance: [commandOf(number)] } })),
  { number: 7, what: "a fake was added outside the tests", reason: "thêm 1 file giả lập ngoài phần test", title: "Thêm ngân hàng giả", files: { "src/fake-bank.mjs": "export const pay = () => true;\n" } },
  { number: 8, what: "a criterion is checked by hand", reason: "1 tiêu chí cần bạn kiểm tay", title: "Thêm trang giỏ hàng", files: addsCase(oldTestOf(8)), task: { criteria: [CRITERION, MANUAL_CRITERION] } },
];
const CONFIRMED_LATER = 27;
interface LaterChange {
  number: number;
  what: string;
  files: Record<string, string | null>;
  // Why it waits for a person; null when the review confirmed all of it, so it is merged.
  reason: string | null;
  task?: Partial<Task>;
}
// The task changed one old test; then CI failed, and the fix task of the PR Worker did this on the same branch.
const BY_FIX_TASK: LaterChange[] = [
  { number: 21, what: "deleted another old test", reason: "xoá 1 file test cũ", files: { [oldTestOf(21, "price")]: null } },
  { number: 22, what: "changed the test config", reason: "sửa 1 file cấu hình CI hoặc test", files: { "vitest.config.mjs": "export default { retry: 5 };\n" } },
  { number: 23, what: "changed the CI config", reason: "sửa 1 file cấu hình CI hoặc test", files: { ".github/workflows/ci.yml": "on: workflow_dispatch\n" } },
  { number: 24, what: "changed a file the acceptance command runs", reason: "sửa 1 file do lệnh nghiệm thu chạy", files: { "scripts/check.mjs": "process.exit(0);\n" }, task: { acceptance: ["node scripts/check.mjs"] } },
  { number: 25, what: "added a fake outside the tests", reason: "thêm 1 file giả lập ngoài phần test", files: { "src/fake-bank.mjs": "export const pay = () => true;\n" } },
  { number: 26, what: "changed another old test, which the review did not confirm", reason: "sửa 2 file test cũ", files: addsCase(oldTestOf(26, "price")) },
  { number: CONFIRMED_LATER, what: "changed another old test, which the review confirmed too", reason: null, files: addsCase(oldTestOf(CONFIRMED_LATER, "price")) },
];
const FAILING: Sample[] = [
  { number: FIXED_ELSEWHERE, title: "Thêm trang nợ", files: { "src/debt.mjs": "export {};\n" } },
  { number: STOPPED_BY_PERSON, title: "Thêm trang kho", files: { "src/stock.mjs": "export {};\n" } },
  { number: STILL_FAILING, title: "Thêm trang thuế", files: { "src/tax.mjs": "export {};\n" } },
];

const NO_CI: Sample = { number: WITHOUT_CI, title: "Thêm ca, repository không có CI", files: addsCase(oldTestOf(WITHOUT_CI)) };

const lines = new Map<number, string[]>();
const taskIdOf = (number: number) => `task-${number}`;

function openWithTask(shop: FakeRepository, { number, title, files, task = {} }: Sample, checks: object[], boxes: readonly string[] = []): Task {
  openPullRequestWith(shop, number, title, files, { checks });
  const diff = git(shop.origin, "diff", `refs/heads/main...refs/heads/feat/pr-${number}`);
  const suspectChanges = suspectChangesOf(diff, "shop", task.acceptance?.flatMap(filesNamedIn) ?? []);
  lines.set(number, suspectChanges);
  const allBoxes = [...boxes, ...suspectChanges.map(suspectTodoOf)];
  if (allBoxes.length > 0) changePullRequest(shop, number, { body: bodyWithBoxes(allBoxes) });
  const at = new Date().toISOString();
  return makeTask({ id: taskIdOf(number), homeProjectId: SHOP, title, stage: "done", criteria: [CRITERION], reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "node --test", detail: "" }], suspectChanges, landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }], ...task });
}

const todosOf = (number: number) => (lines.get(number) ?? []).map(suspectTodoOf);
function reportOf(confirmed: readonly string[]): string {
  const done = confirmed.map((line) => `- ${line}\n  Chỉ thêm một ca; ca cũ giữ nguyên.`).join("\n");
  return `# Review\n\n## Important\nNone\n\n## Manual checks done\n${done || "None"}\n\nSummary: Không có lỗi chặn.\nVerdict: clear\n`;
}

const isMergedOn = (shop: FakeRepository, number: number) => pullRequestIn(shop, number).state === "MERGED";
const mergeCallsOf = (shop: FakeRepository, number: number) => ghCallsOf(shop).filter((call) => call.startsWith(`pr merge ${urlOf(number)} `));
const headOf = (shop: FakeRepository, number: number) => git(shop.origin, "rev-parse", `refs/heads/feat/pr-${number}`);

function groupOf(fleet: ReviewFleet, number: number): string {
  const task = fleet.orchestrator.listTasks().find((candidate) => candidate.id === taskIdOf(number));
  return task ? cardOf({ ...fleet, writerCalls: [] }, task).group : "no task";
}

function describe(fleet: ReviewFleet, number: number): string {
  const review: PullRequestReview = reviewOf(fleet, number);
  return `#${number} at ${review.headSha.slice(0, 7)}: decision=${review.decision} CI=${review.checks} board group=${groupOf(fleet, number)} merge calls=${mergeCallsOf(fleet.shop, number).length} reasons="${review.reasons.join(" · ")}"`;
}

const waitsForPerson = (fleet: ReviewFleet, number: number) => reviewOf(fleet, number).decision === "needs-human" && NEEDS_YOU.has(groupOf(fleet, number)) && mergeCallsOf(fleet.shop, number).length === 0 && !isMergedOn(fleet.shop, number);

function checkConfirmations(fleet: ReviewFleet): void {
  const { shop, script } = fleet;
  const [call = "none"] = mergeCallsOf(shop, CONFIRMED);
  check("1. every changed old test confirmed at the head commit, nothing blocking, CI green: merged", isMergedOn(shop, CONFIRMED) && reviewOf(fleet, CONFIRMED).decision === "merged", describe(fleet, CONFIRMED));
  console.log(`  confirmed: ${reviewOf(fleet, CONFIRMED).manualChecksDone.length} files; the merge command: gh ${call}`);
  check("1. an acceptance command that runs the whole suite picks no file: merged", isMergedOn(shop, WHOLE_SUITE), describe(fleet, WHOLE_SUITE));
  check("2. one file left unconfirmed: waits for a person, no merge command", waitsForPerson(fleet, UNCONFIRMED) && reviewOf(fleet, UNCONFIRMED).manualChecksDone.length === 1, describe(fleet, UNCONFIRMED));
  const prompt = script.prompts.find((entry) => entry.number === CONFIRMED)?.prompt ?? "";
  const start = prompt.indexOf(TEST_CHANGE_RULES);
  show("4. what the prompt sent to the review agent says about a changed old test", start === -1 ? "nothing" : prompt.slice(start, prompt.indexOf("\n\n", start)));
  check("4. the prompt says a loosened test is a blocking finding and is not to be listed as done", start !== -1 && TEST_CHANGE_RULES.includes("it is a blocking finding") && TEST_CHANGE_RULES.includes("do not list that file as done"));
}

async function checkOldCommit(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  const before = reviewOf(fleet, OLD_COMMIT);
  check("2. the first commit is confirmed, but its CI runs again: not merged", before.decision === "waiting" && before.manualChecksDone.length === 1 && !isMergedOn(shop, OLD_COMMIT), describe(fleet, OLD_COMMIT));
  commitFiles(shop, `feat/pr-${OLD_COMMIT}`, { [oldTestOf(OLD_COMMIT)]: `${TEST_HEAD}${testText(1)}` }, "loosen it again");
  changePullRequest(shop, OLD_COMMIT, { checks: PASSING_CI });
  script.reports.set(OLD_COMMIT, reportOf([]));
  await poll(fleet);
  const after = reviewOf(fleet, OLD_COMMIT);
  check("2. the confirmation belongs to an older commit: waits for a person, no merge command", waitsForPerson(fleet, OLD_COMMIT) && after.headSha !== before.headSha && after.manualChecksDone.length === 0, `confirmed at ${before.headSha.slice(0, 7)}; ${describe(fleet, OLD_COMMIT)}`);
}

function checkPersonOnly(fleet: ReviewFleet): void {
  for (const { number, what, reason } of PERSON_ONLY) {
    console.log(`  #${number} changes: ${lines.get(number)?.join("; ") || "nothing suspicious"}; the review listed every line as done`);
    check(`3. ${what}: waits for a person`, waitsForPerson(fleet, number) && reviewOf(fleet, number).reasons.join(" · ").includes(reason), describe(fleet, number));
  }
}

function checkWithoutCi(fleet: ReviewFleet): void {
  const review = reviewOf(fleet, WITHOUT_CI);
  check("1. every file confirmed but no CI ran the tests again: waits for a person, no merge command", waitsForPerson(fleet, WITHOUT_CI) && review.manualChecksDone.length === 1 && review.reasons.join(" · ").includes("không có CI nào chạy lại test"), describe(fleet, WITHOUT_CI));
}

async function checkBaseUpdate(fleet: ReviewFleet): Promise<void> {
  const { orchestrator, shop } = fleet;
  await stopFixTasks(fleet);
  await waitFor("the pull requests to need a person", () => FAILING.every(({ number }) => reviewOf(fleet, number).decision === "needs-human"));
  await mergeAsPerson(fleet, THE_FIX);
  for (const number of [FIXED_ELSEWHERE, STILL_FAILING]) {
    const [fixTask] = fixTasksOf(fleet, number);
    await orchestrator.closeTaskDoneElsewhere({ taskId: fixTask?.id ?? "", pullRequest: urlOf(THE_FIX), closedBy: "app-user" });
  }
  const oldHead = headOf(shop, FIXED_ELSEWHERE);
  console.log(`  before: ${describe(fleet, FIXED_ELSEWHERE)}`);
  await orchestrator.reviewPullRequestsNow(undefined);
  const newHead = headOf(shop, FIXED_ELSEWHERE);
  console.log(`  after:  ${describe(fleet, FIXED_ELSEWHERE)}`);
  show(`5. the commit pushed to feat/pr-${FIXED_ELSEWHERE}`, git(shop.origin, "log", "-1", "--format=%h parents %p%n%s", newHead));
  const parents = git(shop.origin, "log", "-1", "--format=%P", newHead).split(" ");
  const isFixIn = git(shop.origin, "ls-tree", "--name-only", newHead, "src/").includes("src/fix.mjs");
  const isWaiting = reviewOf(fleet, FIXED_ELSEWHERE).decision === "waiting" && groupOf(fleet, FIXED_ELSEWHERE) === "waiting-merge";
  check("5. the base with the fix is merged into the pull request, which waits for CI and is not in Needs you", newHead !== oldHead && parents[0] === oldHead && isFixIn && isWaiting, describe(fleet, FIXED_ELSEWHERE));
  await poll(fleet);
  await poll(fleet);
  check("5. and that happens once: the next checks push nothing", headOf(shop, FIXED_ELSEWHERE) === newHead);
  await checkAfterBaseUpdate(fleet);
}

async function checkAfterBaseUpdate(fleet: ReviewFleet): Promise<void> {
  const { shop } = fleet;
  const pushed = headOf(shop, STILL_FAILING);
  changePullRequest(shop, FIXED_ELSEWHERE, { checks: PASSING_CI });
  await poll(fleet);
  check("5. its CI is green now: reviewed and merged with no person", isMergedOn(shop, FIXED_ELSEWHERE), describe(fleet, FIXED_ELSEWHERE));
  const stillFailing = reviewOf(fleet, STILL_FAILING);
  check("6. CI still fails after the base was brought in: needs a person, with that reason", waitsForPerson(fleet, STILL_FAILING) && stillFailing.baseUpdate?.outcome === "pushed" && stillFailing.reasons.join(" ").includes("đã đưa main vào nhánh này một lần") && headOf(shop, STILL_FAILING) === pushed, describe(fleet, STILL_FAILING));
  check("6. a person stopped the fix task: needs a person, and nothing is pushed", waitsForPerson(fleet, STOPPED_BY_PERSON) && !reviewOf(fleet, STOPPED_BY_PERSON).baseUpdate, describe(fleet, STOPPED_BY_PERSON));
}

function writeFiles(worktreePath: string, files: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(files)) {
    const target = join(worktreePath, path);
    if (text === null) rmSync(target);
    else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  }
}

async function checkFixTaskChanges(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  await waitFor("the fix tasks to end", () => BY_FIX_TASK.every(({ number }) => fixTasksOf(fleet, number).every(({ stage }) => stage === "done")));
  await poll(fleet);
  for (const { number, what, reason } of BY_FIX_TASK) {
    const [fixTask] = fixTasksOf(fleet, number);
    const review = reviewOf(fleet, number);
    console.log(`  #${number} the task recorded: ${lines.get(number)?.join("; ")}; fix task "${fixTask?.title}" ${fixTask?.stage}: ${fixTask?.landings.map(({ note }) => note).join()}`);
    console.log(`  #${number} suspicious at ${review.headSha.slice(0, 7)}: ${review.headChanges?.lines.join("; ")}; confirmed by the review: ${review.manualChecksDone.length}`);
    if (reason) check(`3. a fix task ${what}: waits for a person`, waitsForPerson(fleet, number) && review.reasons.join(" · ").includes(reason), describe(fleet, number));
    else check(`1. a fix task ${what}: merged`, isMergedOn(shop, number) && review.manualChecksDone.length === 2, describe(fleet, number));
  }
  const later = suspectTodoOf(`shop: \`${oldTestOf(CONFIRMED_LATER, "price")}\` (existing test changed)`);
  check("4. the prompt also names the old test the fix task changed, which has no box", script.prompts.some(({ number, prompt }) => number === CONFIRMED_LATER && prompt.includes(`- ${later}`)));
}

function checkNothingToDo(fleet: ReviewFleet): void {
  for (const [number, text] of NOTHING_TO_DO) {
    const [call = "none"] = mergeCallsOf(fleet.shop, number);
    check(`9. a manual section that says "${text}" is no work for a person: merged`, isMergedOn(fleet.shop, number) && reviewOf(fleet, number).manualChecks.length === 0, `${describe(fleet, number)} command: gh ${call}`);
  }
}

async function run(work: string): Promise<void> {
  const shop = createShop(work);
  const everyTest = [1, 2, 3, 4, 6, 8, 43, WHOLE_SUITE, WITHOUT_CI, ...ACCEPTANCE_FORMS.map(([number]) => number), ...BY_FIX_TASK.map(({ number }) => number)].flatMap((number) => [oldTestOf(number), oldTestOf(number, "price")]);
  commitFiles(shop, "main", { ...Object.fromEntries(everyTest.map((path) => [path, `${TEST_HEAD}${testText(1)}`])), "vitest.config.mjs": "export default {};\n", "test/jest-e2e.json": '{ "testRegex": ".e2e-spec.ts$" }\n', "e2e/playwright.ci.config.ts": "export default { retries: 0 };\n", "test/__snapshots__/cart.snap": "total: 12\n", "test/fixtures/cart.json": '{ "total": 12 }\n', ".github/workflows/ci.yml": "on: push\n", "scripts/check.mjs": "process.exit(1);\n" }, "add the old tests");
  const tasks = [
    ...[...TEST_CHANGES, ...PERSON_ONLY].map((sample) => openWithTask(shop, sample, PASSING_CI)),
    openWithTask(shop, NO_CI, []),
    ...BY_FIX_TASK.map(({ number, task = {} }) => openWithTask(shop, { number, title: `Thêm ca test ${number}`, files: addsCase(oldTestOf(number)), task }, FAILING_CI)),
    ...FAILING.map((sample) => openWithTask(shop, sample, FAILING_CI)),
    ...[...NOTHING_TO_DO].map(([number, text]) => openWithTask(shop, { number, title: `Thêm trang ${number}`, files: { [`src/page-${number}.mjs`]: "export {};\n" } }, PASSING_CI, [text])),
  ];
  openPullRequestWith(shop, THE_FIX, "Sửa CI", { "src/fix.mjs": "export const fixed = true;\n" }, { draft: true });
  writeStartState(work, shop, tasks);
  const fleet = await openFleet(work, shop, newScript());
  for (const task of tasks) {
    const number = Number(task.id.slice("task-".length));
    fleet.script.reports.set(number, reportOf(todosOf(number)));
  }
  for (const { number, files } of BY_FIX_TASK) fleet.script.developers.set(number, (worktreePath) => {
    writeFiles(worktreePath, files);
    changePullRequest(shop, number, { checks: PASSING_CI });
  });
  fleet.script.reports.set(CONFIRMED_LATER, reportOf([...todosOf(CONFIRMED_LATER), suspectTodoOf(`shop: \`${oldTestOf(CONFIRMED_LATER, "price")}\` (existing test changed)`)]));
  fleet.script.reports.set(UNCONFIRMED, reportOf(todosOf(UNCONFIRMED).slice(0, 1)));
  fleet.script.duringReview.set(OLD_COMMIT, () => changePullRequest(shop, OLD_COMMIT, { checks: PENDING_CI }));
  await fleet.orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);

  checkConfirmations(fleet);
  await checkOldCommit(fleet);
  checkPersonOnly(fleet);
  checkWithoutCi(fleet);
  await checkFixTaskChanges(fleet);
  checkNothingToDo(fleet);
  await checkBaseUpdate(fleet);
}

const work = mkdtempSync(join(tmpdir(), "agent-fleet-reviewed-tests-"));
try {
  await run(work);
} catch (error) {
  check("the check ran to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await deleteTemporaryFolder(work);
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
console.log(results.every(Boolean) ? "PASS" : "FAIL");
process.exit(results.every(Boolean) ? 0 : 1);
