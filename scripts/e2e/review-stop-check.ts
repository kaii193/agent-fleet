import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { BLOCKING_RULES, SEVERE_FINDINGS } from "../../packages/daemon/src/review-rules.ts";
import { criteriaOf, criteriaWithoutProof, followUpHeadingOf, followUpLinesOf, reviewRoundOf } from "../../packages/shared/src/index.ts";
import { buildAppWhenOutdated, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { commitFiles, openPullRequestWith, SHOP, waitFor, workerSettingsOf } from "./fix-task-ready-fleet.ts";
import { bodyWithBoxes, changePullRequest, createFakeRepository, FAILING_CI, FAKE_GH, openPullRequest, PASSING_CI, pullRequestIn, SETUP_KEY, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";
import { commentOn, createShop, fixTasksOf, followUpTasksOf, mergeAsPerson, newScript, OLD_TEST_FILE, openFleet, poll, reviewOf, stopFixTasks, writeStartState, type ReviewFleet, type ReviewPrompt } from "./review-stop-fleet.ts";

process.env.AGENT_FLEET_GH = FAKE_GH;

const VIEWPORT = { width: 1500, height: 1000 };
const FOLLOW_UP_TITLE = "Chuyển thành task làm sau (không chặn merge)";
const NO_TASK_YET = "Để làm sau (không chặn merge), chưa có task";
const LATE_RULE = "only a severe finding blocks the merge";

const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const show = (title: string, text: string) => console.log(`--- ${title} ---\n${text}\n---`);

interface Finding {
  title: string;
  place: string | null;
  why?: string;
}

const EMPTY_CART: Finding = { title: "Giỏ hàng rỗng làm sập trang", place: "src/cart.mjs:1" };
const NEGATIVE: Finding = { title: "Tổng tiền sai khi có món âm", place: "src/cart.mjs:7" };
const ROUNDING: Finding = { title: "Làm tròn sai khi giá có số lẻ", place: "src/price.mjs:12" };
const SLOW_LIST: Finding = { title: "Danh sách đơn tải lại hai lần khi đổi trang", place: "src/orders.mjs:40" };
const LOST_ORDER: Finding = { title: "Huỷ đơn làm mất các đơn khác", place: "src/orders.mjs:9", why: SEVERE_FINDINGS[0] };
const STILL_NEGATIVE: Finding = { ...NEGATIVE, why: SEVERE_FINDINGS[5] };

function sectionText(heading: string, findings: readonly Finding[]): string {
  const items = findings.map(({ title, place, why }, index) => [`### ${index + 1}. ${title}`, ...(place ? [`\`${place}\``] : []), ...(why ? [`Blocks because: ${why}`] : []), "- Failure scenario: mở trang với dữ liệu đó, kết quả sai.", "- Fix: sửa đúng chỗ đó."].join("\n"));
  return `## ${heading}\n${items.join("\n\n") || "None"}`;
}

function reportWith(important: readonly Finding[], followUps: readonly Finding[] | null, verdict = important.length > 0 ? "blocking" : "clear"): string {
  const sections = [sectionText("Important", important), ...(followUps ? [sectionText("Follow-up", followUps)] : [])];
  return `# Review\n\n${sections.join("\n\n")}\n\nSummary: ${important.length > 0 ? `Có ${important.length} lỗi phải sửa.` : "Không còn lỗi nặng."}\nVerdict: ${verdict}\n`;
}

const FIRST_REPORT = reportWith([EMPTY_CART, NEGATIVE], null);
const SECOND_REPORT = reportWith([NEGATIVE], null);
const DEFERRED = [ROUNDING, SLOW_LIST];
const LATE_CLEAR = reportWith([], DEFERRED);

const PULL_REQUESTS: Array<{ number: number; title: string; third: string }> = [
  { number: 1, title: "Thêm giỏ hàng", third: LATE_CLEAR },
  { number: 2, title: "Thêm huỷ đơn", third: reportWith([LOST_ORDER], DEFERRED) },
  { number: 3, title: "Thêm tổng tiền", third: reportWith([STILL_NEGATIVE], DEFERRED) },
  { number: 4, title: "Thêm giảm giá", third: reportWith([LOST_ORDER], DEFERRED, "clear") },
  { number: 5, title: "Thêm lọc đơn", third: LATE_CLEAR },
  { number: 6, title: "Thêm khuyến mãi", third: LATE_CLEAR },
  { number: 7, title: "Thêm bản đồ", third: LATE_CLEAR },
  { number: 8, title: "Thêm hoá đơn", third: LATE_CLEAR },
  { number: 9, title: "Thêm trang khách", third: LATE_CLEAR },
  { number: 10, title: "Thêm trang đơn", third: LATE_CLEAR },
  { number: 11, title: "Thêm trang giá", third: reportWith([], [{ title: "Lỗi không ghi chỗ", place: null }]) },
  { number: 12, title: "Thêm trang nợ", third: LATE_CLEAR },
  { number: 13, title: "Thêm trang kho", third: LATE_CLEAR },
  { number: 14, title: "Thêm trang quà", third: LATE_CLEAR },
  { number: 15, title: "Thêm trang thuế", third: LATE_CLEAR.replace("## Follow-up", "### Follow-up") },
  { number: 16, title: "Thêm trang phí", third: LATE_CLEAR.replace("## Follow-up", "## Deferred findings") },
];
const HELD_BACK = [9, 10, 11, 12, 13, 14, 15, 16];
const CHANGES_OLD_TEST = [8, 12];

function pushCommit(shop: FakeRepository, number: number, round: number): string {
  return commitFiles(shop, `feat/pr-${number}`, { [`src/part-${number}.mjs`]: `export const part = ${round};\n` }, `round ${round}`);
}

function provenTaskOf(number: number, title: string): Task {
  const at = new Date().toISOString();
  const criterion = "Khách thấy hoá đơn — Proof: node --test";
  return makeTask({ id: `old-test-task-${number}`, homeProjectId: SHOP, title, stage: "done", criteria: [criterion], reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, proofChecks: [{ criterion, strength: "rerun", command: "node --test", detail: "" }], suspectChanges: [`shop: \`${OLD_TEST_FILE}\` (existing test changed)`], landings: [{ projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] });
}

const describeReview = (review: PullRequestReview) => `decision=${review.decision} round=${reviewRoundOf(review)} reasons="${review.reasons.join(" · ")}"`;
const promptsOf = (prompts: readonly ReviewPrompt[], number: number) => prompts.filter((entry) => entry.number === number).map((entry) => entry.prompt);
const isMergedOn = (shop: FakeRepository, number: number) => pullRequestIn(shop, number).state === "MERGED";

async function checkFirstRounds(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  for (const round of [1, 2]) {
    for (const { number } of PULL_REQUESTS) {
      script.reports.set(number, round === 1 ? FIRST_REPORT : SECOND_REPORT);
      if (round > 1) pushCommit(shop, number, round);
    }
    await poll(fleet);
    const review = reviewOf(fleet, 1);
    const fixTasks = fixTasksOf(fleet, 1);
    const prompt = promptsOf(script.prompts, 1).at(-1) ?? "";
    const isAsToday = review.decision === "blocked" && review.reviewVerdict === "blocking" && fixTasks.length === round && !isMergedOn(shop, 1);
    check(`1. review ${round} with an Important finding blocks the pull request and makes a fix task`, isAsToday && reviewRoundOf(review) === round, `${describeReview(review)} GitHub=${pullRequestIn(shop, 1).state} fix tasks=${fixTasks.length} last="${fixTasks.at(-1)?.title}"`);
    check(`1. the prompt of review ${round} holds today's rules and none of the late ones`, prompt.includes(BLOCKING_RULES) && !prompt.includes(LATE_RULE), `today's rules=${prompt.includes(BLOCKING_RULES)} late rules=${prompt.includes(LATE_RULE)}`);
    await stopFixTasks(fleet);
  }
  const { id } = reviewOf(fleet, 1);
  for (let again = 0; again < 2; again++) {
    await fleet.orchestrator.reviewPullRequestsNow(id);
    await poll(fleet);
  }
  const review = reviewOf(fleet, 1);
  check("1. 'Review again' twice on the same commit does not move it to a later round", reviewRoundOf(review) === 2 && review.reviewVerdict === "blocking" && !isMergedOn(shop, 1) && !(promptsOf(script.prompts, 1).at(-1) ?? "").includes(LATE_RULE), describeReview(review));
}

function breakDuringReview({ shop, script }: ReviewFleet): void {
  script.duringReview.set(5, () => changePullRequest(shop, 5, { checks: FAILING_CI }));
  script.duringReview.set(6, () => changePullRequest(shop, 6, { mergeable: "CONFLICTING" }));
  script.duringReview.set(7, () => changePullRequest(shop, 7, { body: bodyWithBoxes([SETUP_KEY]) }));
}

async function checkThirdRound(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  breakDuringReview(fleet);
  for (const { number, third } of PULL_REQUESTS.filter((entry) => !HELD_BACK.includes(entry.number))) {
    script.reports.set(number, third);
    pushCommit(shop, number, 3);
  }
  await poll(fleet);
  checkLatePrompt(promptsOf(script.prompts, 1).at(-1) ?? "");
  checkMerged(fleet);
  checkStillBlocked(fleet);
  checkOtherGates(fleet);
  checkHeldTasks(fleet);
}

function checkLatePrompt(prompt: string): void {
  const start = prompt.indexOf("This is review round 3");
  show("5. what the prompt of review 3 adds", prompt.slice(start, prompt.indexOf("Write your report to exactly")));
  const missing = SEVERE_FINDINGS.filter((finding) => !prompt.includes(`- ${finding};`));
  check("5. the prompt of review 3 lists every severe problem", start !== -1 && missing.length === 0 && !prompt.includes(BLOCKING_RULES), `listed=${SEVERE_FINDINGS.length - missing.length}/${SEVERE_FINDINGS.length}`);
  const [first = "", second = ""] = prompt.slice(prompt.indexOf("Review round 1, commit")).split("Review round 2, commit");
  check("5. the prompt of review 3 holds the report of review 1 and of review 2", [EMPTY_CART, NEGATIVE].every(({ title }) => first.includes(title)) && second.includes(NEGATIVE.title) && !second.includes(EMPTY_CART.title), `review 1 names ${first.match(/^### /gm)?.length ?? 0} findings, review 2 names ${second.match(/^### /gm)?.length ?? 0}`);
}

function namesEveryPlace(text: string): boolean {
  return DEFERRED.every(({ title, place }) => text.includes(`${title} (${place})`));
}

function checkMerged(fleet: ReviewFleet): void {
  const { shop, script } = fleet;
  const [task, ...others] = followUpTasksOf(fleet, 1);
  const merges = script.merges.filter((merge) => merge.url === urlOf(1));
  check("2. review 3 with only findings that are not severe: the pull request is merged", isMergedOn(shop, 1) && reviewOf(fleet, 1).decision === "merged", `GitHub=${pullRequestIn(shop, 1).state} decision=${reviewOf(fleet, 1).decision}`);
  check("2. exactly one follow-up task, made before the merge, names every finding with file and line", task !== undefined && others.length === 0 && merges.length === 1 && merges[0]?.followUpsBefore === 1 && namesEveryPlace(task.description), `follow-up tasks=${others.length + (task ? 1 : 0)} follow-up tasks when the merge was asked=${merges[0]?.followUpsBefore}`);
  show(`2. the follow-up task "${task?.title}"`, task?.description ?? "missing");
  const comment = commentOn(shop, 1);
  show("6. the status comment on the merged pull request", comment);
  check("6. the comment of the merged pull request names the round, each deferred finding and the task", comment.includes("Lần review thứ 3") && comment.includes(FOLLOW_UP_TITLE) && namesEveryPlace(comment) && comment.includes(task?.id.slice(0, 8) ?? "missing"));
}

function checkStillBlocked(fleet: ReviewFleet): void {
  const cases: Array<[number, string, Finding]> = [[2, "3. review 3 with a severe finding", LOST_ORDER], [3, "3. review 3 with an earlier Important finding still not fixed", NEGATIVE], [4, "3. a report that says clear and still lists a severe finding", LOST_ORDER]];
  for (const [number, name, finding] of cases) {
    const review = reviewOf(fleet, number);
    const fixTask = fixTasksOf(fleet, number).at(-1);
    const isBlocked = review.decision === "blocked" && !isMergedOn(fleet.shop, number) && followUpTasksOf(fleet, number).length === 0;
    check(`${name}: still blocked`, isBlocked, `${describeReview(review)} GitHub=${pullRequestIn(fleet.shop, number).state} follow-up tasks=${followUpTasksOf(fleet, number).length}`);
    const text = fixTask?.description ?? "";
    check(`${name}: its fix task asks for that finding and for no deferred one`, fixTasksOf(fleet, number).length === 3 && text.includes(finding.title) && DEFERRED.every(({ title }) => !text.includes(title)), `fix tasks=${fixTasksOf(fleet, number).length}`);
  }
  const comment = commentOn(fleet.shop, 2);
  show("6. the status comment on the blocked pull request", comment);
  check("6. the comment of the blocked pull request names the round and each deferred finding", comment.includes("Lần review thứ 3") && namesEveryPlace(comment));
}

const OTHER_GATES: Array<[number, string, string, string]> = [
  [5, "CI fails", "CI failing: unit tests", "blocked"],
  [6, "it conflicts", "Conflicts with main", "blocked"],
  [7, "a setup is not confirmed", "MAP_API_KEY", "needs-human"],
  [8, "an old test changed", OLD_TEST_FILE, "needs-human"],
];

function checkOtherGates(fleet: ReviewFleet): void {
  for (const [number, why, expected, decision] of OTHER_GATES) {
    const review = reviewOf(fleet, number);
    const isRound3 = reviewRoundOf(review) === 3 && review.reviewVerdict === "clear";
    const isAsked = fleet.script.merges.some((merge) => merge.url === urlOf(number));
    check(`11. review 3 is clear but ${why}: not merged`, isRound3 && review.decision === decision && review.reasons.join(" ").includes(expected.replace(OLD_TEST_FILE, "test")) && !isMergedOn(fleet.shop, number) && !isAsked, `${describeReview(review)} verdict=${review.reviewVerdict} GitHub=${pullRequestIn(fleet.shop, number).state}`);
  }
}

// Any of these may be merged by a person or by GitHub before the worker gets to it.
function checkHeldTasks(fleet: ReviewFleet): void {
  const held = OTHER_GATES.map(([number]) => ({ number, tasks: followUpTasksOf(fleet, number) }));
  const isReady = held.every(({ number, tasks }) => tasks.length === 1 && tasks[0]?.stage === "on-hold" && namesEveryPlace(tasks[0].description) && reviewOf(fleet, number).followUpTaskId === tasks[0].id);
  check("2. a pull request that waits for something else already has its one follow-up task, On hold", isReady, held.map(({ number, tasks }) => `#${number} ${pullRequestIn(fleet.shop, number).state}: ${tasks.length} task, ${tasks[0]?.stage}`).join(" · "));
  for (const number of [7, 8]) {
    const comment = commentOn(fleet.shop, number);
    show(`6. the status comment on #${number}, which waits for a person`, comment);
    check(`6. the comment on #${number} names the task that really exists`, comment.includes(`${FOLLOW_UP_TITLE}: task \`${followUpTasksOf(fleet, number)[0]?.id.slice(0, 8)}\``) && namesEveryPlace(comment));
  }
}

async function checkPersonMerges(fleet: ReviewFleet, number: number, findings: number): Promise<void> {
  const before = followUpTasksOf(fleet, number);
  await mergeAsPerson(fleet, number);
  await poll(fleet);
  await waitFor(`the follow-up task of #${number} to pass or fail its intake`, () => followUpTasksOf(fleet, number).every((task) => task.stage === "failed" || task.devRunIds.length > 0));
  const after = followUpTasksOf(fleet, number);
  const isKept = before.length === 1 && before[0]?.stage === "on-hold" && after.length === 1 && after[0]?.id === before[0].id && criteriaOf(after[0].description).length === findings + 1;
  const isAsked = fleet.script.merges.some((merge) => merge.url === urlOf(number));
  check(`2. a person merges #${number} on GitHub: its one follow-up task was there before and starts by itself`, isKept && isMergedOn(fleet.shop, number) && !isAsked && after[0]?.stage === "developing", `GitHub=${pullRequestIn(fleet.shop, number).state} asked by the worker=${isAsked} tasks before=${before.length} (${before[0]?.stage}) after=${after.length} (${after[0]?.stage}${after[0]?.failureReason ? `: ${after[0].failureReason}` : ""}) deferred findings=${findings}`);
}

async function checkGatesReleased(fleet: ReviewFleet): Promise<void> {
  const { shop, orchestrator } = fleet;
  await stopFixTasks(fleet);
  changePullRequest(shop, 5, { checks: PASSING_CI });
  changePullRequest(shop, 6, { mergeable: "MERGEABLE" });
  changePullRequest(shop, 7, { body: pullRequestIn(shop, 7).body.replace("- [ ]", "- [x]") });
  await poll(fleet);
  const states = [5, 6, 7].map((number) => `#${number} ${pullRequestIn(shop, number).state}, ${followUpTasksOf(fleet, number).length} follow-up task`);
  check("11. each of them was held by that alone: once it is put right the pull request merges", [5, 6, 7].every((number) => isMergedOn(shop, number) && followUpTasksOf(fleet, number).length === 1) && !isMergedOn(shop, 8), `${states.join(" · ")} · #8 (old test) ${pullRequestIn(shop, 8).state}`);
  check("2. only the pull requests with a clear review got a follow-up task, one each", orchestrator.listTasks().filter((task) => task.followsPullRequest).length === 5);
}

async function checkIntake(fleet: ReviewFleet): Promise<void> {
  const { orchestrator } = fleet;
  await waitFor("the follow-up task to pass or fail its intake", () => followUpTasksOf(fleet, 1).every((task) => task.stage === "failed" || task.devRunIds.length > 0));
  const [task] = followUpTasksOf(fleet, 1);
  const criteria = criteriaOf(task?.description ?? "");
  show("9. each criterion of the follow-up task", criteria.map((criterion, index) => `${index + 1}. ${criterion}\n   at intake: ${task?.proofPlan?.[index]?.status} (${task?.proofPlan?.[index]?.detail})`).join("\n"));
  check("9. every criterion of the follow-up task has its Proof", criteria.length === DEFERRED.length + 1 && criteriaWithoutProof(criteria).length === 0, `criteria=${criteria.length} without Proof=${criteriaWithoutProof(criteria).length}`);
  const isAtWork = orchestrator.listRuns().some((run) => run.taskId === task?.id && run.role === "dev");
  check("9. it passes the handover check after the merge and reaches a developer", task?.stage === "developing" && isAtWork && task.targetBranch === "main" && !task.fixesPullRequest, `stage=${task?.stage} target branch=${task?.targetBranch}${task?.failureReason ? ` reason=${task.failureReason}` : ""}`);
}

async function setRescuer({ orchestrator }: ReviewFleet, isEnabled: boolean): Promise<void> {
  await orchestrator.saveWorkerSettings({ ...workerSettingsOf("task-rescuer", isEnabled), projectIds: [] });
}

async function checkCannotCreate(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  await setRescuer(fleet, false);
  for (const number of [9, 11, 12]) {
    script.reports.set(number, PULL_REQUESTS.find((entry) => entry.number === number)?.third ?? "");
    pushCommit(shop, number, 3);
  }
  await poll(fleet);
  await poll(fleet);
  for (const [number, why] of [[9, "Task Rescue Worker"], [11, "không ghi file và dòng"], [12, "Task Rescue Worker"]] as const) {
    const review = reviewOf(fleet, number);
    const comment = commentOn(shop, number);
    const isHeld = !isMergedOn(shop, number) && review.decision === "needs-human" && followUpTasksOf(fleet, number).length === 0;
    check(`4. the follow-up task cannot be made (${why}): not merged, needs a person, with the reason`, isHeld && review.reasons.join(" ").includes(why) && comment.includes("cần người làm") && comment.includes(why), `${describeReview(review)} GitHub=${pullRequestIn(shop, number).state} follow-up tasks=${followUpTasksOf(fleet, number).length} reason in the comment=${comment.includes(why)}`);
  }
  const noted = fleet.orchestrator.listWorkerActivity("pr-reviewer").filter((entry) => entry.kind === "needs-person" && entry.url === urlOf(9));
  check("4. the same reason is noted once, not at every check", noted.length === 1, `notes=${noted.length}`);
  const warned = reviewOf(fleet, 12).reasons.join(" · ");
  await setRescuer(fleet, true);
  await poll(fleet);
  check("4. a pull request a person must merge says so next to its own reason, and gets its task once the reason is gone", warned.includes("test cũ") && warned.includes("Khoan merge: chưa tạo được task làm sau") && followUpTasksOf(fleet, 12).length === 1 && reviewOf(fleet, 12).decision === "needs-human" && !reviewOf(fleet, 12).reasons.join(" ").includes("Khoan merge") && !isMergedOn(shop, 12), `before="${warned}" after: ${describeReview(reviewOf(fleet, 12))} follow-up tasks=${followUpTasksOf(fleet, 12).length}`);
  check("4. once the reason is gone the next check makes one task and merges", isMergedOn(shop, 9) && followUpTasksOf(fleet, 9).length === 1 && !isMergedOn(shop, 11), `GitHub=${pullRequestIn(shop, 9).state} follow-up tasks=${followUpTasksOf(fleet, 9).length}`);
}

// Their developers fetch the base branch as they start; a merge at that moment would disturb it.
async function waitForFollowUpsToStart(fleet: ReviewFleet, numbers: readonly number[]): Promise<void> {
  const hasStarted = (task: Task) => task.stage === "failed" || fleet.orchestrator.listRuns().some((run) => run.taskId === task.id && run.role === "dev" && run.status !== "queued");
  await waitFor("the follow-up tasks of merged pull requests to start", () => numbers.flatMap((number) => followUpTasksOf(fleet, number)).every(hasStarted));
}

// The review of one pull request ends while GitHub is still merging the other one.
async function checkReviewEndsDuringMerge(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  const pair = [13, 14];
  let endLastReview: () => void = () => undefined;
  const [first = 0, last = 0] = pair;
  script.reviewEndsAfter.set(last, new Promise((done) => (endLastReview = done)));
  const verdictsBefore: Array<string | null> = [];
  script.duringMerge.set(urlOf(first), async () => {
    verdictsBefore.push(reviewOf(fleet, last).reviewVerdict);
    endLastReview();
    await waitFor(`the review of #${last} to end during the merge of #${first}`, () => reviewOf(fleet, last).reviewVerdict === "clear");
  });
  for (const number of pair) {
    script.reports.set(number, LATE_CLEAR);
    pushCommit(shop, number, 3);
  }
  await poll(fleet);
  const merges = pair.map((number) => script.merges.filter((merge) => merge.url === urlOf(number)));
  const isInWindow = verdictsBefore.length === 1 && verdictsBefore[0] === null && merges.every((asked) => asked.length === 1);
  const hasOneTask = merges.every(([merge]) => merge?.followUpsBefore === 1) && pair.every((number) => followUpTasksOf(fleet, number).length === 1);
  check(`2. a review that ends while another pull request is being merged: #${last} still gets its one task before its merge`, isInWindow && hasOneTask && pair.every((number) => isMergedOn(shop, number)), pair.map((number, index) => `#${number} ${pullRequestIn(shop, number).state}, tasks when the merge was asked=${merges[index]?.[0]?.followUpsBefore}, now=${followUpTasksOf(fleet, number).length}`).join(" · "));
  await waitForFollowUpsToStart(fleet, pair);
}

async function checkMisnamedSections(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  const misnamed = [15, 16];
  for (const number of misnamed) {
    script.reports.set(number, PULL_REQUESTS.find((entry) => entry.number === number)?.third ?? "");
    pushCommit(shop, number, 3);
  }
  await poll(fleet);
  for (const number of misnamed) {
    const review = reviewOf(fleet, number);
    check(`3. a report that says clear under a wrong section heading: #${number} is blocked, not merged with its findings unseen`, review.decision === "blocked" && !isMergedOn(shop, number), `${describeReview(review)} heading="${/^#+ (?:Follow-up|Deferred findings)$/m.exec(script.reports.get(number) ?? "")?.[0]}" GitHub=${pullRequestIn(shop, number).state}`);
  }
  await stopFixTasks(fleet);
  script.reports.set(16, LATE_CLEAR);
  await fleet.orchestrator.reviewPullRequestsNow(reviewOf(fleet, 16).id);
  await poll(fleet);
  check("3. 'Review again' with the right headings then merges it with its one follow-up task", isMergedOn(shop, 16) && followUpTasksOf(fleet, 16).length === 1 && namesEveryPlace(followUpTasksOf(fleet, 16)[0]?.description ?? ""), `GitHub=${pullRequestIn(shop, 16).state} follow-up tasks=${followUpTasksOf(fleet, 16).length}`);
  await waitForFollowUpsToStart(fleet, [16]);
}

// The task always follows the newest review: none for a blocked commit, the new list for a clear one.
async function checkNewCommits(fleet: ReviewFleet): Promise<void> {
  const { shop, script } = fleet;
  script.reports.set(12, reportWith([LOST_ORDER], DEFERRED));
  pushCommit(shop, 12, 4);
  await poll(fleet);
  check("3. a new commit with a severe finding is blocked and takes the unstarted follow-up task away", reviewOf(fleet, 12).decision === "blocked" && followUpTasksOf(fleet, 12).length === 0 && commentOn(shop, 12).includes(NO_TASK_YET), `${describeReview(reviewOf(fleet, 12))} follow-up tasks=${followUpTasksOf(fleet, 12).length}`);
  await stopFixTasks(fleet);
  script.reports.set(12, reportWith([], [ROUNDING]));
  pushCommit(shop, 12, 5);
  await poll(fleet);
  const [task, ...others] = followUpTasksOf(fleet, 12);
  check("2. the next clear review makes one task with the findings that are left", others.length === 0 && Boolean(task?.description.includes(ROUNDING.title)) && !task?.description.includes(SLOW_LIST.title), `${describeReview(reviewOf(fleet, 12))} follow-up tasks=${followUpTasksOf(fleet, 12).length}`);
}

async function checkRestarts(before: ReviewFleet): Promise<ReviewFleet> {
  const { work, shop, script } = before;
  const restarted = await openFleet(work, shop, script);
  check("7. after a restart the round is still known", reviewRoundOf(reviewOf(restarted, 10)) === 2 && reviewOf(restarted, 10).blockedReviews?.length === 2, describeReview(reviewOf(restarted, 10)));
  script.reports.set(10, LATE_CLEAR);
  script.neverMerged.add(urlOf(10));
  pushCommit(shop, 10, 3);
  void poll(restarted);
  await waitFor("the merge of #10 to be asked", () => script.merges.some((merge) => merge.url === urlOf(10)));
  check("7. the next review after the restart is review 3", (promptsOf(script.prompts, 10).at(-1) ?? "").includes("This is review round 3"), `prompt says: ${/This is review round \d+/.exec(promptsOf(script.prompts, 10).at(-1) ?? "")?.[0]}`);

  const reviewsPath = join(work, "pr-reviews.json");
  const saved = JSON.parse(readFileSync(reviewsPath, "utf8")) as PullRequestReview[];
  writeFileSync(reviewsPath, JSON.stringify(saved.map((review) => (review.number === 10 ? { ...review, followUpTaskId: null } : review))));
  script.neverMerged.clear();
  const again = await openFleet(work, shop, script);
  const tasksBefore = followUpTasksOf(again, 10).length;
  await poll(again);
  check("7. stopped between making the task and merging: merged after the restart, still one task", tasksBefore === 1 && isMergedOn(shop, 10) && followUpTasksOf(again, 10).length === 1, `tasks before=${tasksBefore} after=${followUpTasksOf(again, 10).length} GitHub=${pullRequestIn(shop, 10).state}`);
  return again;
}

interface Checked {
  fleet: ReviewFleet;
  // Records of three pull requests at round 3: merged, blocked, and waiting for a person.
  shown: Array<{ review: PullRequestReview; state: string; comment: string }>;
  followUps: Task[];
}

async function checkFleet(work: string): Promise<Checked> {
  const shop = createShop(work);
  for (const { number, title } of PULL_REQUESTS) openPullRequestWith(shop, number, title, { [`src/part-${number}.mjs`]: "export const part = 1;\n" });
  writeStartState(work, shop, CHANGES_OLD_TEST.map((number) => provenTaskOf(number, `Hoá đơn ${number}`)));
  const fleet = await openFleet(work, shop, newScript());
  for (const { number } of PULL_REQUESTS) fleet.script.reports.set(number, FIRST_REPORT);
  await fleet.orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await checkFirstRounds(fleet);
  await checkThirdRound(fleet);
  await checkGatesReleased(fleet);
  const shown = ([[1, "merged"], [2, "blocked"], [8, "waiting for a person"]] as const).map(([number, state]) => ({ review: reviewOf(fleet, number), state, comment: commentOn(fleet.shop, number) }));
  const followUps = [1, 8].flatMap((number) => followUpTasksOf(fleet, number));
  await checkPersonMerges(fleet, 8, DEFERRED.length);
  await checkIntake(fleet);
  await checkCannotCreate(fleet);
  await checkReviewEndsDuringMerge(fleet);
  await checkMisnamedSections(fleet);
  await checkNewCommits(fleet);
  const restarted = await checkRestarts(fleet);
  await checkPersonMerges(restarted, 12, 1);
  return { fleet: restarted, shown, followUps };
}

interface AppSession {
  page: { evaluate: (expression: string) => Promise<string>; click: (testId: string) => Promise<void>; exists: (testId: string) => Promise<boolean>; shoot: (name: string) => Promise<void> };
  daemon: (method: string, params?: object) => Promise<PullRequestReview[] & Task[]>;
  dataDir: string;
  restartDaemon: () => Promise<void>;
}

const OLD_TITLE = "Pull request có từ bản cũ";
const NEW_FIELDS = ["blockedReviews", "followUps", "followUpTaskId", "followUpError"];

function withoutFields(record: object, fields: readonly string[]): object {
  return Object.fromEntries(Object.entries(record).filter(([name]) => !fields.includes(name)));
}

// The files as the version before this change wrote them, opened by a real daemon process.
async function checkOldFiles(blocked: PullRequestReview, shotsDir: string): Promise<void> {
  let shop: FakeRepository | null = null;
  let oldReview: PullRequestReview | null = null;
  const createState = ({ work, dataDir }: { work: string; dataDir: string }) => {
    shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
    const headSha = openPullRequest(shop, 20, OLD_TITLE, "What changes.");
    oldReview = { ...blocked, id: `${SHOP}#20`, number: 20, title: OLD_TITLE, url: urlOf(20), headRef: "feat/pr-20", headSha, reviewedSha: headSha, fixRequestedSha: headSha };
    writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify([withoutFields(oldReview, NEW_FIELDS)]));
    return { runs: [], tasks: [withoutFields(makeTask({ id: "old-task", homeProjectId: SHOP, title: "Task từ bản cũ", stage: "on-hold" }), ["followsPullRequest"])], workerSettings: [{ ...workerSettingsOf("pr-reviewer", true), mode: "shadow" }] };
  };
  await withIsolatedApp({ name: "review-stop-old", projects: [{ id: SHOP, name: "shop" }], createState, environment: { AGENT_FLEET_GH: FAKE_GH }, shotsDir, viewport: VIEWPORT }, async ({ daemon, restartDaemon }: AppSession) => {
    const firstOf = async () => (await daemon("listPullRequestReviews"))[0];
    const loaded = await firstOf();
    const [task] = await daemon("listTasks");
    const kept = ["title", "url", "reviewSummary", "reviewVerdict", "reviewPath", "fixTaskIds"] as const;
    const isKept = kept.every((field) => JSON.stringify(loaded?.[field]) === JSON.stringify(oldReview?.[field]));
    check("7. files of the older version open in a real daemon with nothing lost", isKept && task?.title === "Task từ bản cũ" && loaded?.blockedReviews?.length === 1, `kept ${kept.join(", ")}; task "${task?.title}"; blocked commits=${loaded?.blockedReviews?.length}`);
    if (shop) commitFiles(shop, "feat/pr-20", { "src/fixed.mjs": "export {};\n" }, "fix it");
    await daemon("reviewPullRequestsNow");
    const moved = await firstOf();
    check("7. the pull request blocked before the update is in round 2 after its next commit", moved !== undefined && reviewRoundOf(moved) === 2, `round=${moved ? reviewRoundOf(moved) : "missing"}`);
    await restartDaemon();
    const after = await firstOf();
    check("7. and still after the real daemon is restarted", after !== undefined && reviewRoundOf(after) === 2 && after.title === OLD_TITLE, `round=${after ? reviewRoundOf(after) : "missing"}`);
  });
}

// The app on the very records the fleet above wrote; GitHub is unreachable, so nothing changes them.
async function checkApp({ shown, followUps }: Checked, shotsDir: string): Promise<void> {
  const waiting = shown.find(({ review }) => review.number === 8)?.review;
  const createState = ({ dataDir }: { dataDir: string }) => {
    writeFileSync(join(dataDir, "pr-reviews.json"), JSON.stringify(shown.map(({ review }) => review)));
    const tasks = followUps.map(({ id, title, description, followsPullRequest, createdAt, updatedAt }) => makeTask({ id, title, description, followsPullRequest, createdAt, updatedAt, homeProjectId: SHOP, stage: "on-hold", isChecked: true }));
    return { runs: [], tasks, workerSettings: [workerSettingsOf("pr-reviewer", true)] };
  };
  await withIsolatedApp({ name: "review-stop", projects: [{ id: SHOP, name: "shop" }], createState, shotsDir, viewport: VIEWPORT }, async ({ page }: AppSession) => {
    await page.click("tab-prs");
    await waitUntil("the review rounds", () => page.exists("review-follow-ups"));
    for (const { review, state, comment } of shown) {
      const text = await page.evaluate(`document.querySelector('[data-pull-request-url="${review.url}"]').innerText`);
      show(`6. what the app shows for the ${state} pull request #${review.number}`, text);
      const lines = followUpLinesOf(review);
      const heading = state === "blocked" ? NO_TASK_YET : FOLLOW_UP_TITLE;
      check(`6. the app and the comment say of the ${state} pull request: "${heading}"`, followUpHeadingOf(review) === heading && text.includes(heading) && comment.includes(heading));
      check(`6. the app names the round and each deferred finding of the ${state} pull request, as the comment does`, text.includes("Lần review thứ 3") && lines.length === DEFERRED.length && lines.every((line) => text.includes(line) && comment.includes(line)));
    }
    await page.shoot("6-pull-requests-tab");
    await page.evaluate(`document.querySelector('[data-pull-request-url="${waiting?.url}"] [data-testid="open-follow-up-task"]').click()`);
    await waitUntil("the follow-up task to open", () => page.exists("task-detail"));
    check("6. the app opens the follow-up task from the pull request", (await page.evaluate(`document.querySelector('[data-testid="task-detail"]').dataset.taskId`)) === waiting?.followUpTaskId && Boolean(waiting?.followUpTaskId));
  });
}

const work = mkdtempSync(join(tmpdir(), "agent-fleet-review-stop-"));
const shotsDir = process.argv[2] ?? join(work, "shots");
mkdirSync(shotsDir, { recursive: true });
try {
  const checked = await checkFleet(work);
  await buildAppWhenOutdated();
  await checkOldFiles(reviewOf(checked.fleet, 2), shotsDir);
  await checkApp(checked, shotsDir);
} catch (error) {
  check("the check ran to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await deleteTemporaryFolder(work);
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
