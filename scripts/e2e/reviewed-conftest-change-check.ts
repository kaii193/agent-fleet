import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { CONFTEST_CHANGE_RULES } from "../../packages/daemon/src/pr-reviewer.ts";
import { suspectChangesOf } from "../../packages/daemon/src/suspect-changes.ts";
import { suspectTodoOf } from "../../packages/shared/src/index.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { cardOf, commitFiles, openPullRequestWith, SHOP, workerSettingsOf } from "./fix-task-ready-fleet.ts";
import { createShop, newScript, openFleet, poll, reviewOf, writeStartState, type ReviewFleet } from "./review-stop-fleet.ts";
import { bodyWithBoxes, changePullRequest, FAKE_GH, ghCallsOf, git, PASSING_CI, pullRequestIn, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";

process.env.AGENT_FLEET_GH = FAKE_GH;

const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const CONFIRMED = 1;
const OLD_UNCONFIRMED = 2;
const OLD_CONFIRMED = 3;
const UNCONFIRMED = 4;
const IN_CI_FOLDER = 5;
const TITLES = new Map([[CONFIRMED, "Thêm ca cho giỏ hàng"], [OLD_UNCONFIRMED, "Thêm ca cho giá"], [OLD_CONFIRMED, "Thêm ca cho đơn"], [UNCONFIRMED, "Thêm ca cho kho"], [IN_CI_FOLDER, "Thêm ca cho script CI"]]);
const CRITERION = "Khách thấy tổng tiền — Proof: `pytest`";
const NEEDS_YOU = new Set(["setup", "pull-request"]);
const CONFTEST_BEFORE = "import pytest\n\n\n@pytest.fixture\ndef cart():\n    return []\n";
const CONFTEST_AFTER = `${CONFTEST_BEFORE}\n\n@pytest.fixture\ndef full_cart():\n    return [1, 2]\n`;
const TEST_BEFORE = "def test_empty(cart):\n    assert len(cart) == 0\n";
const TEST_AFTER = `${TEST_BEFORE}\n\ndef test_full(full_cart):\n    assert len(full_cart) == 2\n`;

// Each pull request has files of its own, so merging one does not conflict with the next.
const conftestOf = (number: number) => (number === IN_CI_FOLDER ? ".github/scripts/conftest.py" : `tests/part${number}/conftest.py`);
const testOf = (number: number) => `tests/part${number}/test_cart.py`;
// Written out as the older version saved them.
const conftestBoxOf = (number: number) => suspectTodoOf(`shop: \`${conftestOf(number)}\` (CI or test config changed)`);
const testBoxOf = (number: number) => suspectTodoOf(`shop: \`${testOf(number)}\` (existing test changed)`);
const headOf = (shop: FakeRepository, number: number) => git(shop.origin, "rev-parse", `refs/heads/feat/pr-${number}`);

function openWithTask(shop: FakeRepository, number: number, title: string): Task {
  openPullRequestWith(shop, number, title, { [conftestOf(number)]: CONFTEST_AFTER, [testOf(number)]: TEST_AFTER }, { checks: PASSING_CI });
  const suspectChanges = suspectChangesOf(git(shop.origin, "diff", `refs/heads/main...refs/heads/feat/pr-${number}`), "shop");
  changePullRequest(shop, number, { body: bodyWithBoxes(suspectChanges.map(suspectTodoOf)) });
  console.log(`  #${number} "${title}" changes: ${suspectChanges.join("; ")}`);
  const at = new Date().toISOString();
  return makeTask({ id: `task-${number}`, homeProjectId: SHOP, title, stage: "done", criteria: [CRITERION], reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "pytest", detail: "" }], suspectChanges, landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] });
}

// The shape pr-reviews.json had before this rule: no field says how the review was told about conftest.py.
function savedByOlderVersion(shop: FakeRepository, number: number, manualChecksDone: string[]): object {
  const headSha = headOf(shop, number);
  const manualChecks = [conftestBoxOf(number), testBoxOf(number)];
  const lines = [`shop: \`${conftestOf(number)}\` (CI or test config changed)`, `shop: \`${testOf(number)}\` (existing test changed)`];
  return { id: `${SHOP}#${number}`, projectId: SHOP, repository: "shop", number, title: TITLES.get(number), url: urlOf(number), baseRef: "main", headRef: `feat/pr-${number}`, headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks, manualChecksDone, reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Không có lỗi chặn.", reviewPath: null, reviewError: null, decision: "needs-human", reasons: ["PR sửa 1 file cấu hình CI hoặc test, sửa 1 file test cũ", "Cần bạn xem rồi merge"], checkedAt: new Date().toISOString(), headChanges: { sha: headSha, baseRef: "main", lines } };
}

function reportOf(confirmed: readonly string[]): string {
  const done = confirmed.map((line) => `- ${line}\n  Chỉ thêm; mọi phép kiểm cũ giữ nguyên.`).join("\n");
  return `# Review\n\n## Important\nNone\n\n## Manual checks done\n${done || "None"}\n\nSummary: Không có lỗi chặn.\nVerdict: clear\n`;
}

const isMergedOn = (shop: FakeRepository, number: number) => pullRequestIn(shop, number).state === "MERGED";
const mergeCallsOf = (shop: FakeRepository, number: number) => ghCallsOf(shop).filter((call) => call.startsWith(`pr merge ${urlOf(number)} `));
const reviewsOf = ({ script }: ReviewFleet, number: number) => script.prompts.filter((entry) => entry.number === number);

function groupOf(fleet: ReviewFleet, number: number): string {
  const task = fleet.orchestrator.listTasks().find(({ id }) => id === `task-${number}`);
  return task ? cardOf({ ...fleet, writerCalls: [] }, task).group : "no task";
}

function describe(fleet: ReviewFleet, number: number): string {
  const review: PullRequestReview = reviewOf(fleet, number);
  return `#${number} at ${review.headSha.slice(0, 7)}: decision=${review.decision} board group=${groupOf(fleet, number)} confirmed=${review.manualChecksDone.length} reviews started here=${reviewsOf(fleet, number).length} merge calls=${mergeCallsOf(fleet.shop, number).length} reasons="${review.reasons.join(" · ")}"`;
}

function checkMerged(fleet: ReviewFleet, number: number, name: string, headSha: string): void {
  const { shop } = fleet;
  const calls = mergeCallsOf(shop, number);
  console.log(`  the merge command: gh ${calls[0] ?? "none"}`);
  const isSameCommit = reviewOf(fleet, number).headSha === headSha && headOf(shop, number) === headSha && (calls[0] ?? "").includes(headSha);
  check(name, isMergedOn(shop, number) && calls.length === 1 && isSameCommit && reviewsOf(fleet, number).length === 1, describe(fleet, number));
}

async function run(work: string): Promise<void> {
  const shop = createShop(work);
  const numbers = [...TITLES.keys()];
  commitFiles(shop, "main", Object.fromEntries(numbers.flatMap((number) => [[conftestOf(number), CONFTEST_BEFORE], [testOf(number), TEST_BEFORE]])), "add the old tests");
  const tasks = [...TITLES].map(([number, title]) => openWithTask(shop, number, title));
  writeStartState(work, shop, tasks);
  writeFileSync(join(work, "pr-reviews.json"), JSON.stringify([savedByOlderVersion(shop, OLD_UNCONFIRMED, [testBoxOf(OLD_UNCONFIRMED)]), savedByOlderVersion(shop, OLD_CONFIRMED, [conftestBoxOf(OLD_CONFIRMED), testBoxOf(OLD_CONFIRMED)])]));
  const heads = new Map(numbers.map((number) => [number, headOf(shop, number)]));

  const fleet = await openFleet(work, shop, newScript());
  for (const number of numbers) fleet.script.reports.set(number, reportOf(number === UNCONFIRMED ? [testBoxOf(number)] : [conftestBoxOf(number), testBoxOf(number)]));
  for (const number of [OLD_UNCONFIRMED, OLD_CONFIRMED]) {
    console.log(`  before: ${describe(fleet, number)}`);
    check(`2. #${number} as the older version saved it is loaded and waits for a person`, reviewOf(fleet, number).decision === "needs-human" && !isMergedOn(shop, number));
  }
  let mergedBeforeReview = 0;
  for (const number of [OLD_UNCONFIRMED, OLD_CONFIRMED]) fleet.script.duringReview.set(number, () => {
    mergedBeforeReview += mergeCallsOf(shop, number).length;
  });
  await fleet.orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);
  await poll(fleet);

  checkMerged(fleet, CONFIRMED, "1. conftest.py and an old test confirmed at the head commit, nothing blocking, CI green: merged", heads.get(CONFIRMED) ?? "");
  const prompt = reviewsOf(fleet, CONFIRMED)[0]?.prompt ?? "";
  check("1. the prompt sent to the review agent says what loosening conftest.py means", prompt.includes(CONFTEST_CHANGE_RULES));
  checkMerged(fleet, OLD_UNCONFIRMED, "2. saved by the older version, conftest.py not confirmed: reviewed once more, merged at the same commit", heads.get(OLD_UNCONFIRMED) ?? "");
  checkMerged(fleet, OLD_CONFIRMED, "2. saved by the older version, conftest.py confirmed without the new rules: reviewed once more, merged at the same commit", heads.get(OLD_CONFIRMED) ?? "");
  check("2. neither was merged before its new review", mergedBeforeReview === 0);
  check("3. conftest.py not confirmed: waits for a person, no merge command, no second review", reviewOf(fleet, UNCONFIRMED).decision === "needs-human" && NEEDS_YOU.has(groupOf(fleet, UNCONFIRMED)) && mergeCallsOf(shop, UNCONFIRMED).length === 0 && !isMergedOn(shop, UNCONFIRMED) && reviewsOf(fleet, UNCONFIRMED).length === 1, describe(fleet, UNCONFIRMED));
  check("4. conftest.py in .github/ confirmed by the review: still waits for a person, no merge command", reviewOf(fleet, IN_CI_FOLDER).decision === "needs-human" && reviewOf(fleet, IN_CI_FOLDER).manualChecksDone.length === 2 && NEEDS_YOU.has(groupOf(fleet, IN_CI_FOLDER)) && mergeCallsOf(shop, IN_CI_FOLDER).length === 0 && !isMergedOn(shop, IN_CI_FOLDER), describe(fleet, IN_CI_FOLDER));
}

const work = mkdtempSync(join(tmpdir(), "agent-fleet-reviewed-conftest-"));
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
