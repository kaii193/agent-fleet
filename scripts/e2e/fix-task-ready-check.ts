import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProofCheck, Task } from "@agent-fleet/shared";
import { fixTaskInputOf, type FixTaskContext, type WrittenFixTask } from "../../packages/daemon/src/fix-task-writer.ts";
import { mayMergeByItself } from "../../packages/daemon/src/task-coordinator.ts";
import { rejectionTextOf, suspectTodoOf } from "../../packages/shared/src/index.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { bodyWithBoxes, FAILING_CI, FAKE_GH, ghCallsOf, git, urlOf, type Check, type FakeRepository } from "./setup-gate-samples.ts";
import { ACCENTED_LEGACY, ACCENTED_LEGACY_TEXT, ACCENTED_NOTES, cardOf, CART_FILE, changePullRequest, CHECK_COMMAND, commitFiles, fixTasksOf, LEGACY_FILE, openPullRequestWith, poll, pullRequestStateOf, refuseMerges, settledFixTaskOf, SHOP, startFleet, TEST_COMMAND, waitFor, workerSettingsOf, type Fleet, type FleetScript } from "./fix-task-ready-fleet.ts";

process.env.AGENT_FLEET_GH = FAKE_GH;

const LONG_REPORT_LIMIT = 40_000;
const LONG_FINDINGS = 7;
const OLD_TEST_COUNT = 11;
const PROVEN_CRITERIA = Array.from({ length: 7 }, (_, index) => `Kết quả ${index + 1} hiện đúng — Proof: node --test`);
const OLD_TESTS = Array.from({ length: OLD_TEST_COUNT }, (_, index) => `shop: \`test/old-${index + 1}.test.mjs\` (existing test changed)`);
const MISSING_CRITERIA_WORDS = /không có tiêu chí|chưa được chạy lại|kiểm tay/;

const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

interface Finding {
  title: string;
  place: string;
}

const THREE_FINDINGS: Finding[] = [
  { title: "Giỏ hàng rỗng làm sập trang", place: "src/cart.mjs:1" },
  { title: "Tổng tiền sai khi có món âm", place: "src/cart.mjs:7" },
  { title: "Mã giảm giá dùng được hai lần", place: "src/coupon.mjs:12" },
];
const MANY_FINDINGS: Finding[] = Array.from({ length: LONG_FINDINGS }, (_, index) => ({ title: `Lỗi số ${index + 1} của báo cáo dài`, place: `src/long-${index + 1}.mjs:${(index + 1) * 11}` }));

function blockingReport(findings: readonly Finding[], story = ""): string {
  const sections = findings.map(({ title, place }, index) => `### ${index + 1}. ${title}\n\`${place}\`\n- Failure scenario: dữ liệu ${index + 1} cho ra kết quả sai. ${story}\n- Fix: sửa đúng chỗ đó.`);
  return `# Review\n**${findings.length} Important · 1 Nit · 0 Pre-existing**\n\n## Important\n${sections.join("\n\n")}\n\n## Nit\n### 1. Tên biến\n${story}\n\nSummary: Có ${findings.length} lỗi phải sửa.\nVerdict: blocking\n`;
}

const CLEAR_REPORT = "# Review\n\nSummary: Thay đổi ổn.\nVerdict: clear\n";
const LONG_REPORT = blockingReport(MANY_FINDINGS, "Diễn giải rất dài. ".repeat(500));

function reportOf(title: string): string {
  if (title.includes("long report")) return LONG_REPORT;
  return title.includes("Blocked") ? blockingReport(THREE_FINDINGS) : CLEAR_REPORT;
}

function writtenTask({ number }: FixTaskContext, hasProof: boolean): WrittenFixTask {
  const command = `${TEST_COMMAND} test/fix-${number}.test.mjs`;
  const proof = hasProof ? ` — Proof: \`${command}\` passes` : "";
  const lines = [...THREE_FINDINGS.map(({ title, place }) => `${title} (${place}) no longer happens`), "counting items still works (must not break)"];
  return { canFix: true, blocker: null, title: `Fix the cart of #${number}`, description: `The cart is right.\n\nDone when:\n${lines.map((line) => `- ${line}${proof}`).join("\n")}\n\nNothing else changes.`, goal: null };
}

const SCRIPT_GOAL = "`node scripts/check.mjs` prints that the cart is right";

function withEveryProof(written: WrittenFixTask, command: string): WrittenFixTask {
  return { ...written, description: written.description.replace(/Proof: `[^`]+`/g, `Proof: \`${command}\``) };
}

const write: FleetScript["write"] = (context, attempt) => {
  if (context.title.includes("writer fails")) throw new Error("The model is not reachable");
  if (context.title.includes("second write fails")) {
    if (attempt > 1) throw new Error("The model is not reachable");
    return writtenTask(context, false);
  }
  if (context.title.includes("never proven")) return writtenTask(context, false);
  if (context.title.includes("proof passes already")) return withEveryProof(writtenTask(context, true), TEST_COMMAND);
  if (context.title.includes("goal always measures a script")) return { ...writtenTask(context, true), goal: SCRIPT_GOAL };
  if (context.title.includes("goal first measures a script")) return { ...writtenTask(context, true), goal: attempt > 1 ? null : SCRIPT_GOAL };
  if (context.title.includes("proven second")) return writtenTask(context, attempt > 1);
  return writtenTask(context, true);
};

async function checkReachesDeveloper(fleet: Fleet, number: number, name: string): Promise<Task | undefined> {
  const task = await settledFixTaskOf(fleet, number);
  const isRunning = task?.stage === "developing" && task.devRunIds.length === 1 && task.needsPerson === null;
  const plan = (task?.proofPlan ?? []).map((proof) => `${proof.status}: ${proof.command}`).join(" | ");
  check(name, fixTasksOf(fleet, number).length === 1 && isRunning, `tasks=${fixTasksOf(fleet, number).length} step=${task?.stage} developer runs=${task?.devRunIds.length} proof plan=[${plan}]${task?.failureReason ? ` reason=${task.failureReason}` : ""}`);
  return task;
}

function openConflict(shop: FakeRepository, number: number, title: string, path: string, theirs: string, ours: string | null): void {
  openPullRequestWith(shop, number, title, { [path]: theirs }, { mergeable: "CONFLICTING" });
  commitFiles(shop, "main", { [path]: ours }, `main changes ${path}`);
}

function openAccentedConflicts(shop: FakeRepository): void {
  openConflict(shop, 23, "Out of date, accented name", ACCENTED_NOTES, "notes of the pull request\n", "notes of main\n");
  openConflict(shop, 24, "Out of date, accented name deleted in main", ACCENTED_LEGACY, `${ACCENTED_LEGACY_TEXT}thêm\n`, null);
}

async function checkAccentedConflicts(fleet: Fleet, developer: string): Promise<void> {
  await checkReachesDeveloper(fleet, 23, `4. a conflict in "${ACCENTED_NOTES}", ${developer}: the standard text passes both gates`);
  await checkReachesDeveloper(fleet, 24, `4. "${ACCENTED_LEGACY}" changed on one side and deleted on the other, ${developer}: the standard text passes both gates`);
}

const reviewOf = ({ orchestrator }: Fleet, number: number) => orchestrator.listPullRequestReviews().find((review) => review.number === number);
const PASSES_ALREADY = "tiêu chí có lệnh đã pass sẵn";
const BLAMES_THE_COMMAND = "Lệnh nghiệm thu của task không chạy được";
const MAX_FIX_TASKS = 3;
const MAX_WRITES = 3;
const CLAIMS_AN_AGENT = /is resolving|đang sửa bằng|fix task \w+ created/;

async function checkGoesToPerson(fleet: Fleet, number: number, name: string, reason: string): Promise<void> {
  await waitFor(`the comment on #${number}`, () => (reviewOf(fleet, number)?.statusComment ?? "").includes(reason)).catch(() => undefined);
  const review = reviewOf(fleet, number);
  const text = review?.reasons.join(" · ") ?? "";
  const comment = review?.statusComment ?? "";
  const isRunning = fixTasksOf(fleet, number).some((task) => task.devRunIds.length > 0);
  check(name, review?.decision === "needs-human" && text.includes(reason) && !CLAIMS_AN_AGENT.test(text + comment) && comment.includes(reason) && !isRunning, `decision=${review?.decision} reason="${text}" comment names it=${comment.includes(reason)}`);
}

async function checkWrittenTasks(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: ["*"], reportOf, write });
  const { shop, orchestrator, writerCalls } = fleet;
  openPullRequestWith(shop, 1, "Blocked by three findings", { "src/one.mjs": "export const one = 1;\n" });
  openPullRequestWith(shop, 2, "Blocked, proven second", { "src/two.mjs": "export const two = 2;\n" });
  openPullRequestWith(shop, 3, "Blocked, never proven", { "src/three.mjs": "export const three = 3;\n" });
  openPullRequestWith(shop, 4, "Red CI, writer fails", { "src/four.mjs": "export const four = 4;\n" }, { checks: FAILING_CI });
  openPullRequestWith(shop, 6, "Blocked by a long report", { "src/six.mjs": "export const six = 6;\n" });
  openPullRequestWith(shop, 7, "Blocked, writer fails", { "src/seven.mjs": "export const seven = 7;\n" });
  openConflict(shop, 5, "Out of date notes", "notes.txt", "notes of the pull request\n", "notes of main\n");
  openConflict(shop, 8, "Out of date legacy", LEGACY_FILE, "export const legacy = 2;\n", null);
  openPullRequestWith(shop, 9, "Docs only, writer fails", { "docs/guide.md": "# Guide\n" }, { checks: FAILING_CI });
  openPullRequestWith(shop, 18, "Blocked, goal first measures a script", { "src/eighteen.mjs": "export {};\n" });
  openPullRequestWith(shop, 22, "Blocked, proof passes already", { "src/twentytwo.mjs": "export {};\n" });
  openPullRequestWith(shop, 19, "Blocked, goal always measures a script", { "src/nineteen.mjs": "export {};\n" });
  openPullRequestWith(shop, 25, "Blocked, second write fails", { "src/twentyfive.mjs": "export {};\n" });
  openAccentedConflicts(shop);
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);

  await checkReachesDeveloper(fleet, 1, "1. a pull request blocked by three findings gets one fix task that reaches the developer with no person");

  const callsOf = (number: number) => writerCalls.filter((call) => call.number === number);
  await checkReachesDeveloper(fleet, 2, "2. a first text without Proof is written again and that task is created");
  const gapsHandedOver = callsOf(2)[1]?.previous?.gaps ?? [];
  check("2. the task was written exactly twice, the second time with what was missing", callsOf(2).length === 2 && callsOf(2)[0]?.previous === undefined && THREE_FINDINGS.every(({ title }) => gapsHandedOver.join("\n").includes(title)), `writes=${callsOf(2).length} missing=${JSON.stringify(gapsHandedOver)}`);

  await poll(fleet);
  const refused = orchestrator.listPullRequestReviews().find((review) => review.number === 3);
  const why = refused?.reasons[0] ?? "";
  check("3. no task is created when all three texts lack Proof, and the pull request needs a person with the reason", fixTasksOf(fleet, 3).length === 0 && refused?.decision === "needs-human" && why.includes("4 tiêu chí chưa ghi cách chứng minh"), `tasks=${fixTasksOf(fleet, 3).length} decision=${refused?.decision} reason="${why}"`);
  check("3. it is not written again at the next checks of the same commit", callsOf(3).length === MAX_WRITES, `writes=${callsOf(3).length}`);

  await checkReachesDeveloper(fleet, 4, "4. failing CI: the standard text passes both gates");
  await checkReachesDeveloper(fleet, 7, "4. a blocking review: the standard text passes both gates");
  const fromStandard = await checkReachesDeveloper(fleet, 25, "4. a first text without Proof and a second writer call that fails: the standard text passes both gates");
  check("4. the writer was called twice for it, and the one fix task holds the standard text", callsOf(25).length === 2 && fromStandard?.title === "Fix the review findings on PR #25", `writes=${callsOf(25).length} title="${fromStandard?.title}"`);
  await checkReachesDeveloper(fleet, 5, "4. a conflict in a text file: the standard text passes both gates");

  await checkReachesDeveloper(fleet, 8, "4. a file changed on one side and deleted on the other, any command: the standard text passes both gates");
  await checkAccentedConflicts(fleet, "any command");
  await checkReachesDeveloper(fleet, 9, "4. failing CI on a pull request that changes only docs: the standard text passes both gates");
  await checkReachesDeveloper(fleet, 18, "4. a goal that measures a script no acceptance command runs is written again and reaches the developer");
  check("4. that goal was written twice, the second time with the script it may not name", callsOf(18).length === 2 && (callsOf(18)[1]?.previous?.gaps ?? []).join(" ").includes("scripts/check.mjs"), `writes=${callsOf(18).length} missing=${JSON.stringify(callsOf(18)[1]?.previous?.gaps)}`);
  await checkGoesToPerson(fleet, 19, "4. when the goal still measures that script, the pull request needs a person and names the script", "scripts/check.mjs");
  check("4. no task is left behind for it, and it is not written again", fixTasksOf(fleet, 19).length === 0 && callsOf(19).length === MAX_WRITES, `tasks=${fixTasksOf(fleet, 19).length} writes=${callsOf(19).length}`);

  await settledFixTaskOf(fleet, 22);
  for (let write = 1; write < MAX_WRITES; write += 1) {
    await poll(fleet);
    await settledFixTaskOf(fleet, 22);
  }
  await poll(fleet);
  const provesNothing = fixTasksOf(fleet, 22);
  check("4. a task the model wrote with proofs that pass already is written again twice on the same task, then closed", callsOf(22).length === MAX_WRITES && provesNothing.length === 1 && provesNothing[0]?.stage === "rejected" && provesNothing[0].devRunIds.length === 0, `writes=${callsOf(22).length} tasks=${provesNothing.length} step=${provesNothing[0]?.stage} developer runs=${provesNothing[0]?.devRunIds.length}`);
  await checkGoesToPerson(fleet, 22, "4. its pull request needs a person, with that reason", PASSES_ALREADY);

  const longCall = callsOf(6)[0];
  const input = longCall ? fixTaskInputOf(longCall) : "";
  check("5. the sample report is longer than the limit", LONG_REPORT.length > LONG_REPORT_LIMIT && (longCall?.log.length ?? 0) <= LONG_REPORT_LIMIT, `report=${LONG_REPORT.length} handed over=${longCall?.log.length} limit=${LONG_REPORT_LIMIT}`);
  for (const { title, place } of MANY_FINDINGS) check(`5. the writer gets "${title}" at ${place}`, input.includes(title) && input.includes(place));

  await checkStackedConflict(fleet);
  await checkOwnTask(fleet);
}

async function checkStackedConflict(fleet: Fleet): Promise<void> {
  const { shop, orchestrator } = fleet;
  const seed = join(shop.directory, "seed");
  const previousHead = openPullRequestWith(shop, 20, "Earlier work", { "stack.txt": "earlier\n" });
  changePullRequest(shop, 20, { state: "MERGED" });
  git(seed, "switch", "-q", "-c", "feat/pr-21", "feat/pr-20");
  git(seed, "switch", "-q", "main");
  commitFiles(shop, "feat/pr-21", { "stack.txt": "later\n" }, "Later work");
  commitFiles(shop, "main", { "stack.txt": "earlier, changed in main\n" }, "Earlier work, merged");
  const later = makeTask({ id: "stacked", homeProjectId: SHOP, title: "Later work", stage: "done" });
  const landing = { projectId: SHOP, branch: "feat/pr-21", prUrl: urlOf(21), autoMerge: false, state: "open", note: null, openedAt: null, settledAt: null };
  const stackMoves = orchestrator as unknown as { createMoveFixTask: (task: Task, landing: object, move: object) => Promise<void> };
  await stackMoves.createMoveFixTask(later, landing, { branch: "main", previousHead, conflicted: ["stack.txt"] });
  await checkReachesDeveloper(fleet, 21, "4. a conflict of a stacked pull request: the standard text passes both gates");
}

async function checkOwnTask({ orchestrator }: Fleet): Promise<void> {
  const task = await orchestrator.createTask({ homeProjectId: SHOP, title: "A task a person wrote", description: "Show the total.\n\nDone when:\n- the total shows\n- the tax shows", goal: null, acceptance: [], mode: { kind: "workflow", workflowId: "quick" }, priority: "P2", risk: null, dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null, hold: false });
  await waitFor("the refusal", () => orchestrator.listTasks().find((candidate) => candidate.id === task.id)?.stage === "failed");
  const refused = orchestrator.listTasks().find((candidate) => candidate.id === task.id);
  const text = refused ? rejectionTextOf(refused) : null;
  check("14. a person's own task without Proof is still refused", refused?.stopKind === "not-ready" && refused.devRunIds.length === 0 && refused.handoverGaps?.[0]?.code === "no-proof" && text?.includes("2 tiêu chí chưa ghi cách chứng minh") === true, `stop=${refused?.stopKind} developer runs=${refused?.devRunIds.length} reason="${text}"`);
}

async function checkNarrowDeveloper(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: [TEST_COMMAND], reportOf, write, rescuerIsOn: false });
  const { shop, orchestrator, writerCalls } = fleet;
  openPullRequestWith(shop, 1, "Blocked by three findings", { "src/one.mjs": "export const one = 1;\n" });
  openPullRequestWith(shop, 4, "Red CI, writer fails", { "src/four.mjs": "export const four = 4;\n" }, { checks: FAILING_CI });
  openConflict(shop, 5, "Out of date cart", CART_FILE, "export const total = (items) => items.length + 0;\n", "export const total = (items) => [...items].length;\n");
  openConflict(shop, 8, "Out of date notes", "notes.txt", "notes of the pull request\n", "notes of main\n");
  openPullRequestWith(shop, 9, "Docs only, writer fails", { "docs/guide.md": "# Guide\n" }, { checks: FAILING_CI });
  openAccentedConflicts(shop);
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);
  const waiting = orchestrator.listPullRequestReviews().find((review) => review.number === 1)?.fixError ?? "";
  check("3. with the Task Rescue Worker off, no model is called and the pull request says what to turn on", writerCalls.length === 0 && orchestrator.listTasks().length === 0 && waiting.includes("bật Task Rescue Worker"), `writes=${writerCalls.length} tasks=${orchestrator.listTasks().length} reason="${waiting}"`);
  await orchestrator.saveWorkerSettings({ ...workerSettingsOf("task-rescuer", true), projectIds: [] });
  await poll(fleet);
  await checkReachesDeveloper(fleet, 1, "1. once it is on, the next check creates the task by itself, for a developer with one allowed command");
  await checkReachesDeveloper(fleet, 4, "4. failing CI, developer with one allowed command: the standard text passes both gates");
  await checkReachesDeveloper(fleet, 5, "4. a conflict in a code file, developer with one allowed command: the standard text passes both gates");
  await checkReachesDeveloper(fleet, 8, "4. a conflict in a text file, developer with one allowed command: the standard text passes both gates");
  await checkReachesDeveloper(fleet, 9, "4. failing CI on docs only, developer with one allowed command: the standard text passes both gates");
  await checkAccentedConflicts(fleet, "developer with one allowed command");
}

async function checkRenamedOnBothSides(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: [TEST_COMMAND], reportOf, write });
  const { shop, orchestrator } = fleet;
  openPullRequestWith(shop, 1, "Out of date, renamed on both sides", { [ACCENTED_LEGACY]: null, "tài liệu/bản của tôi.txt": ACCENTED_LEGACY_TEXT }, { mergeable: "CONFLICTING" });
  commitFiles(shop, "main", { [ACCENTED_LEGACY]: null, "tài liệu/bản của main.txt": ACCENTED_LEGACY_TEXT }, "main renames it too");
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);
  await checkReachesDeveloper(fleet, 1, "4. an accented file renamed on both sides: the standard text passes both gates");
}

async function checkUnpreparedWorktree(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: [TEST_COMMAND], reportOf, write });
  const { shop, orchestrator } = fleet;
  openPullRequestWith(shop, 1, "Out of date, main cannot be merged in", { "src/one.mjs": "export const one = 1;\n" }, { mergeable: "CONFLICTING" });
  commitFiles(shop, "main", { "src/other.mjs": "export {};\n" }, "main moves on");
  const allowMerges = refuseMerges(shop);
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await poll(fleet);
  const stopped = await settledFixTaskOf(fleet, 1);
  const shown = stopped?.needsPerson ?? "";
  check("4. when main cannot be merged in, the task names that cause and what to do, not a command that never ran", stopped?.stage === "failed" && shown.includes("không gộp được nhánh main") && shown.includes("Resume") && !shown.includes(BLAMES_THE_COMMAND) && (stopped.failureReason ?? "").includes("merges are refused here"), `needs="${shown}" detail="${stopped?.failureReason?.split("\n")[0]}"`);
  await checkGoesToPerson(fleet, 1, "4. its pull request names the same cause", "không gộp được nhánh main");
  allowMerges();
  if (stopped) await orchestrator.startTasks([stopped.id]);
  await checkReachesDeveloper(fleet, 1, "4. once the cause is gone, Resume brings the same task to the developer");
}

async function checkRefusedAtIntake(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: [CHECK_COMMAND], reportOf, write });
  const { shop, orchestrator } = fleet;
  openConflict(shop, 1, "Out of date notes", "notes.txt", "notes of the pull request\n", "notes of main\n");
  openPullRequestWith(shop, 2, "Docs only, writer fails", { "docs/guide.md": "# Guide\n" }, { checks: FAILING_CI });
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  await orchestrator.reviewPullRequestsNow(undefined);
  for (const [number, what] of [[1, "a conflict"], [2, "failing CI"]] as const) {
    const refused = await settledFixTaskOf(fleet, number);
    check(`4. no command can fail today for ${what}: the gate still refuses the task`, refused?.stopKind === "not-ready" && refused.devRunIds.length === 0, `stop=${refused?.stopKind} developer runs=${refused?.devRunIds.length}`);
    await waitFor(`#${number} to know the refusal`, () => reviewOf(fleet, number)?.pendingFix === "rewrite").catch(() => undefined);
    const review = reviewOf(fleet, number);
    check(`4. ${what}: before the next check the pull request waits for the worker to write it again, not for a person`, review?.decision === "blocked" && review.pendingFix === "rewrite", `decision=${review?.decision} reason="${review?.reasons.join(" · ")}"`);
  }

  const task = fixTasksOf(fleet, 1)[0];
  if (!task) return;
  await orchestrator.updateTask(task.id, { ...task, description: `The notes are right.\n\nDone when:\n- the notes hold both sides — Proof: \`${CHECK_COMMAND} notes.test.mjs\` passes` });
  await waitFor("the edited task to reach the developer", () => (fixTasksOf(fleet, 1)[0]?.devRunIds.length ?? 0) > 0);
  const running = reviewOf(fleet, 1);
  check("4. once a person edits that task and it runs, the pull request says an agent is on it again", running?.decision === "blocked" && CLAIMS_AN_AGENT.test(running.reasons.join(" ")), `decision=${running?.decision} reason="${running?.reasons.join(" · ")}"`);
  await poll(fleet);
  await checkGoesToPerson(fleet, 2, "4. the writer fails and the standard text was refused already: the pull request needs a person", "mô tả viết sẵn đã bị từ chối");
  await poll(fleet);
  check("4. the refused task is closed and not made again for the same commit", fixTasksOf(fleet, 2).map(({ stage }) => stage).join() === "rejected", `steps=${fixTasksOf(fleet, 2).map(({ stage }) => stage).join()}`);
  await orchestrator.stopTasks([task.id]);
  await orchestrator.deleteTask(task.id);
  await waitFor("the comment on the deleted task", () => (reviewOf(fleet, 1)?.statusComment ?? "").includes("đã bị xoá")).catch(() => undefined);
  await checkGoesToPerson(fleet, 1, "4. a deleted fix task is not said to be running either", "đã bị xoá");

  openConflict(shop, 3, "Out of date list", "list.txt", "list 0\n", "list of main\n");
  for (let attempt = 1; attempt <= MAX_FIX_TASKS + 1; attempt += 1) {
    commitFiles(shop, "feat/pr-3", { "list.txt": `list ${attempt}\n` }, `try ${attempt}`);
    await poll(fleet);
    await settledFixTaskOf(fleet, 3);
  }
  check("4. a conflict that stays gets three fix tasks at most", fixTasksOf(fleet, 3).length === MAX_FIX_TASKS, `tasks=${fixTasksOf(fleet, 3).length}`);
  await checkGoesToPerson(fleet, 3, "4. after them the pull request needs a person and names no agent", `đã thử ${MAX_FIX_TASKS} task sửa`);
}

const checksOf = (criteria: readonly string[], strength: ProofCheck["strength"]): ProofCheck[] => criteria.map((criterion) => ({ criterion, strength, command: TEST_COMMAND, detail: "" }));

function finishedTask(id: string, number: number, fields: Partial<Task>): Task {
  const at = new Date().toISOString();
  const landing = { projectId: SHOP, branch: `feat/pr-${number}`, prUrl: urlOf(number), autoMerge: false, state: "open" as const, note: null, openedAt: at, settledAt: null };
  return makeTask({ id, homeProjectId: SHOP, title: id, stage: "done", criteria: PROVEN_CRITERIA, proofChecks: checksOf(PROVEN_CRITERIA, "rerun"), reviewVerdict: "clear", isChecked: true, createdAt: at, updatedAt: at, landings: [landing], ...fields });
}

interface ReasonCase {
  name: string;
  number: number;
  fields: Partial<Task>;
  expected: string;
}

const MANUAL_CRITERION = "Màu nút đúng thiết kế (kiểm tay)";
const REASON_CASES: ReasonCase[] = [
  { name: "no criteria", number: 10, fields: { criteria: [], proofChecks: [] }, expected: "Task không có tiêu chí hoàn thành" },
  { name: "criteria not run again", number: 11, fields: { proofChecks: [...checksOf(PROVEN_CRITERIA.slice(0, 5), "rerun"), ...checksOf(PROVEN_CRITERIA.slice(5), "weak")] }, expected: "2 tiêu chí chưa được chạy lại" },
  { name: "a criterion checked by hand", number: 12, fields: { criteria: [...PROVEN_CRITERIA, MANUAL_CRITERION] }, expected: "1 tiêu chí cần bạn kiểm tay" },
  { name: "code nobody reviewed", number: 13, fields: { isCodeUnreviewed: true }, expected: "Code chưa được review" },
  { name: "old tests changed", number: 14, fields: { suspectChanges: OLD_TESTS }, expected: `PR sửa ${OLD_TEST_COUNT} file test cũ` },
];
const EVERY_REASON = 15;
const BOXED = 16;
const PROVEN = 17;

function oldTestFiles(content: string): Record<string, string> {
  return Object.fromEntries(Array.from({ length: OLD_TEST_COUNT }, (_, index) => [`test/old-${index + 1}.test.mjs`, content]));
}

function finishedTasksIn(shop: FakeRepository): Task[] {
  commitFiles(shop, "main", oldTestFiles("export {};\n"), "add the old tests");
  const changesOldTests = [14, EVERY_REASON];
  for (const number of [...REASON_CASES.map((reason) => reason.number), EVERY_REASON, PROVEN]) openPullRequestWith(shop, number, `Finished ${number}`, { [`src/done-${number}.mjs`]: "export {};\n", ...(changesOldTests.includes(number) ? oldTestFiles("export const changed = true;\n") : {}) });
  openPullRequestWith(shop, BOXED, "Finished with boxes", { "src/boxed.mjs": "export {};\n", ...oldTestFiles("export const changed = true;\n") }, {}, bodyWithBoxes(OLD_TESTS.map(suspectTodoOf)));
  const all = { criteria: [MANUAL_CRITERION, ...PROVEN_CRITERIA], proofChecks: checksOf(PROVEN_CRITERIA, "weak"), isCodeUnreviewed: true, suspectChanges: OLD_TESTS };
  return [
    ...REASON_CASES.map(({ number, fields }) => finishedTask(`case-${number}`, number, fields)),
    finishedTask(`case-${EVERY_REASON}`, EVERY_REASON, all),
    finishedTask(`case-${BOXED}`, BOXED, { suspectChanges: OLD_TESTS }),
    finishedTask(`case-${PROVEN}`, PROVEN, {}),
  ];
}

async function checkMergeReasons(work: string): Promise<void> {
  const fleet = await startFleet(work, { developerCommands: ["*"], reportOf, write, tasks: finishedTasksIn });
  const { shop, orchestrator } = fleet;
  await orchestrator.saveWorkerSettings(workerSettingsOf("pr-reviewer", true));
  // These change the same files, so each is reviewed once the one before it waits for a person.
  for (let round = 0; round < 4; round++) await poll(fleet);
  const taskOf = (number: number) => orchestrator.listTasks().find((task) => task.id === `case-${number}`) ?? makeTask({});
  const cardFor = (number: number) => cardOf(fleet, taskOf(number));

  for (const { name, number, expected } of REASON_CASES) {
    const { group, text } = cardFor(number);
    check(`9. the card of a pull request with ${name} says only that`, group === "pull-request" && text === `${expected} · Cần bạn xem rồi merge`, `card="${text}"`);
  }
  const every = cardFor(EVERY_REASON).text;
  check("9. several reasons are all named", ["7 tiêu chí chưa được chạy lại", "1 tiêu chí cần bạn kiểm tay", "Code chưa được review", "PR sửa 11 file test cũ"].every((reason) => every.includes(reason)), `card="${every}"`);

  const boxed = cardFor(BOXED);
  for (const [name, text] of [["checked by the review", cardFor(14).text], ["still open as boxes", boxed.text]] as const) {
    check(`10. 7 proven criteria and 11 changed test files (${name}): the card gives the number and no missing criterion`, text.includes("sửa 11 file test cũ") && !MISSING_CRITERIA_WORDS.test(text), `card="${text}"`);
  }
  check("10. the pull request with open boxes waits for its setup", boxed.group === "setup", `group=${boxed.group}`);

  for (const number of [14, BOXED]) {
    const { state, autoMerge } = pullRequestStateOf(shop, number);
    const review = orchestrator.listPullRequestReviews().find((candidate) => candidate.number === number);
    const mergeCalls = ghCallsOf(shop).filter((call) => call.startsWith("pr merge") && call.includes(urlOf(number)));
    const isHeld = state === "OPEN" && !autoMerge && mergeCalls.length === 0 && !mayMergeByItself(taskOf(number));
    check(`13. pull request #${number} that changes old tests is not merged after two checks, with green CI and a clear review`, isHeld && review?.checks === "passing" && review.reviewVerdict === "clear", `state=${state} auto-merge=${autoMerge} merge calls=${mergeCalls.length} CI=${review?.checks} review=${review?.reviewVerdict}`);
  }
  const proven = pullRequestStateOf(shop, PROVEN);
  check("13. the same worker does merge a proven pull request with no old test changed", proven.state === "MERGED", `state=${proven.state}`);
}

const work = mkdtempSync(join(tmpdir(), "agent-fleet-fix-task-ready-"));
try {
  await checkWrittenTasks(join(work, "written"));
  await checkNarrowDeveloper(join(work, "narrow"));
  await checkRenamedOnBothSides(join(work, "renamed"));
  await checkUnpreparedWorktree(join(work, "unprepared"));
  await checkRefusedAtIntake(join(work, "refused"));
  await checkMergeReasons(join(work, "reasons"));
} catch (error) {
  check("the check ran to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await deleteTemporaryFolder(work);
}
const failed = results.filter((passed) => !passed).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
