import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { StateStore } from "../../packages/daemon/src/state-store.ts";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { addTask, branchCommit, ciPasses, closeChainFleet, contentOn, filesOn, filesShownIn, forcedUpdatesOf, letItSettle, OTHER_TARGET, pullRequestOf, pushAsPerson, runReviewWorker, SHOP, squashMergeAsPerson, startChainFleet, taskOf, untilDone, waitUntil, WEB, withMcpServer, type ChainFleet } from "./dependency-chain-fleet.ts";
import { changePullRequest, git, openPullRequest, readLedger, urlOf } from "./setup-gate-samples.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRendererImport = specifier.startsWith("./") && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/renderer/src/");
    return nextResolve(isRendererImport ? `${specifier}.ts` : specifier, context);
  },
});
const { personActionOf } = await import("../../packages/app/src/renderer/src/task-detail-model.ts");
const { groupKeyOf } = await import("../../packages/app/src/renderer/src/board-groups.ts");
const { collectPullRequestData } = await import("../../packages/app/src/renderer/src/board-pull-requests.ts");
const { dependencyWaitTextOf } = await import("../../packages/app/src/renderer/src/task-status-line.ts");
const { makeTask } = await import("../../packages/app/src/renderer/src/sample-task.ts");

const WHOLE_CHECK_DEADLINE_MS = 12 * 60_000;
const GUIDE = resolve(import.meta.dirname, "..", "..", "skills", "af-fleet-task", "SKILL.md");
const work = mkdtempSync(join(tmpdir(), "agent-fleet-dependency-chain-"));
const results: boolean[] = [];
const started = Date.now();

function check(name: string, passed: boolean, evidence: string): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}\n     ${evidence.replaceAll("\n", "\n     ")}`);
}

function boardOf({ orchestrator }: ChainFleet) {
  const tasks = orchestrator.listTasks();
  const worker = orchestrator.listWorkers().find((candidate) => candidate.id === "pr-reviewer") ?? null;
  return { tasksById: new Map(tasks.map((task) => [task.id, task])), now: new Date(), rescuerActs: false, pullRequests: collectPullRequestData(tasks, orchestrator.listPullRequestReviews(), worker) };
}

function waitingStateOf(fleet: ChainFleet, id: string): string {
  const task = taskOf(fleet, id);
  return `stage=${task.stage} runs=${task.devRunIds.length} board="${dependencyWaitTextOf(task, boardOf(fleet).tasksById)}" reason="${task.dependencyWait?.reason ?? ""}"`;
}

function isWaitingForMergeOf(task: Task, earlierIds: readonly string[]): boolean {
  return task.stage === "backlog" && task.devRunIds.length === 0 && earlierIds.every((id) => task.dependencyWait?.merge.includes(id)) && task.dependencyWait?.finish.length === 0;
}

const seenBy = (fleet: ChainFleet, title: string, role = "dev") => fleet.seenRuns.find((run) => run.title === title && run.role === role);
const reviewOf = (fleet: ChainFleet, taskId: string) => fleet.orchestrator.listPullRequestReviews().find((review) => review.url === urlOf(pullRequestOf(fleet, taskId).number));
const sameList = (left: readonly string[], right: readonly string[]) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

async function checkChainAndMerge(): Promise<void> {
  const fleet = await startChainFleet(join(work, "chain"));
  const { shop, developers } = fleet;
  developers.set("Stock", (path) => writeFileSync(join(path, "stock.txt"), "title: stock\n\n\n\n\namount: 1\n"));
  developers.set("Report", (path) => {
    writeFileSync(join(path, "report.txt"), "report\n");
    writeFileSync(join(path, "stock.txt"), readFileSync(join(path, "stock.txt"), "utf8").replace("amount: 1", "amount: 2"));
  });
  const stock = await addTask(fleet, { title: "Stock", workflowId: "full" });
  const report = await addTask(fleet, { title: "Report", workflowId: "full", dependsOn: [stock.id] });
  const summary = await addTask(fleet, { title: "Summary", workflowId: "full", dependsOn: [stock.id, report.id] });
  await untilDone(fleet, report.id);
  await untilDone(fleet, summary.id);

  const seen = seenBy(fleet, "Report");
  const [stockPr, reportPr, summaryPr] = [stock, report, summary].map((task) => pullRequestOf(fleet, task.id));
  if (!stockPr || !reportPr || !summaryPr) throw new Error("A pull request is missing");
  check("1. the later task ran while the earlier pull request was open, with its code in the worktree", stockPr.state === "OPEN" && seen?.files.includes("stock.txt") === true, `pull request #${stockPr.number} of "Stock": ${stockPr.state}\nfiles "Report" saw when it started: ${seen?.files.join(", ")}`);
  check("1. its developer and its planner are told what the branch already holds", ["dev", "plan"].every((role) => seenBy(fleet, "Report", role)?.prompt.includes("This task builds on work that is not merged yet")), seen?.prompt.split("\n").find((line) => line.startsWith("This task builds on")) ?? "nothing");
  check("1. a third task depending on both runs on top of the same chain", sameList(seenBy(fleet, "Summary")?.files ?? [], ["app.txt", "report.txt", "stock.txt"]) && summaryPr.base === reportPr.head, `files "Summary" saw: ${seenBy(fleet, "Summary")?.files.join(", ")}\nbase of #${summaryPr.number}: ${summaryPr.base}`);

  const dependsLine = reportPr.body.split("\n").find((line) => line.startsWith("Depends on")) ?? "";
  const shown = filesShownIn(shop, reportPr.number);
  check("5. the later pull request shows only its own files", sameList(shown, ["report.txt", "stock.txt"]) && reportPr.base === stockPr.head && sameList(filesShownIn(shop, summaryPr.number), ["summary.txt"]), `#${reportPr.number} into ${reportPr.base}: ${shown.join(", ")} (stock.txt because this task edits one line of it)\n${git(shop.origin, "diff", `refs/heads/${reportPr.base}...refs/heads/${reportPr.head}`, "--unified=0", "--", "stock.txt").split("\n").slice(-2).join("\n")}\n#${summaryPr.number} into ${summaryPr.base}: ${filesShownIn(shop, summaryPr.number).join(", ")}`);
  check("5. it links the earlier pull request", dependsLine.includes(urlOf(stockPr.number)), dependsLine);

  ciPasses(fleet, report.id);
  ciPasses(fleet, summary.id);
  await runReviewWorker(fleet);
  const held = reviewOf(fleet, report.id);
  const isHeld = held?.decision === "waiting" && held.reasons.some((reason) => reason.includes(urlOf(stockPr.number))) && pullRequestOf(fleet, report.id).state === "OPEN";
  check("5. PR Reviewer Worker does not merge it before the earlier one", isHeld && held?.reviewVerdict === "clear" && held.checks === "passing", `decision=${held?.decision} reasons=${JSON.stringify(held?.reasons)} review=${held?.reviewVerdict} CI=${held?.checks} state=${pullRequestOf(fleet, report.id).state}`);

  const headBefore = branchCommit(shop, reportPr.head);
  const reviewsBefore = fleet.seenRuns.filter((run) => run.role === "pr" && run.title === reportPr.title).length;
  ciPasses(fleet, stock.id);
  await runReviewWorker(fleet);
  check("6. the worker squash-merged the earlier pull request", pullRequestOf(fleet, stock.id).state === "MERGED" && git(shop.origin, "rev-list", "--parents", "-1", "main").split(" ").length === 2, `#${stockPr.number}: ${pullRequestOf(fleet, stock.id).state}\nmain: ${git(shop.origin, "log", "--oneline", "main").split("\n").join(" | ")}`);
  await waitUntil(fleet, "Report to move to main", () => taskOf(fleet, report.id).stack === null);
  const movedPr = pullRequestOf(fleet, report.id);
  const movedHead = branchCommit(shop, movedPr.head);
  check("6. the later pull request now goes into the target branch and does not repeat the merged change", movedPr.base === "main" && sameList(filesShownIn(shop, movedPr.number), ["report.txt", "stock.txt"]) && git(shop.origin, "diff", "--numstat", `main...${movedPr.head}`, "--", "stock.txt").startsWith("1\t1\t"), `target branch: ${movedPr.base}\nfiles: ${filesShownIn(shop, movedPr.number).join(", ")}\nlines changed (added, removed, file): ${git(shop.origin, "diff", "--numstat", `main...${movedPr.head}`).replaceAll("\n", " | ")}`);
  const pushes = forcedUpdatesOf(shop, movedPr.head);
  const isOldHeadKept = git(shop.origin, "merge-base", headBefore, movedHead) === headBefore;
  check("6. nothing was force-pushed", pushes.forced === 0 && pushes.updates >= 2 && isOldHeadKept && movedHead !== headBefore, `${pushes.updates} updates of ${movedPr.head}, ${pushes.forced} forced; old head ${headBefore.slice(0, 8)} is an ancestor of ${movedHead.slice(0, 8)}`);
  await runReviewWorker(fleet);
  await waitUntil(fleet, "Report to be merged", () => taskOf(fleet, report.id).landings[0]?.state === "merged");
  const reviewsAfter = fleet.seenRuns.filter((run) => run.role === "pr" && run.title === reportPr.title).length;
  const mergedReport = pullRequestOf(fleet, report.id);
  check("6. it was reviewed again on the new commit and merged", reviewsAfter > reviewsBefore && mergedReport.state === "MERGED" && mergedReport.mergedAtCommit === movedHead, `reviews: ${reviewsBefore} before, ${reviewsAfter} after; result: ${mergedReport.state} at ${mergedReport.mergedAtCommit?.slice(0, 8)}`);
  await waitUntil(fleet, "Summary to move to main", () => taskOf(fleet, summary.id).stack === null);
  await runReviewWorker(fleet);
  await waitUntil(fleet, "Summary to be merged", () => taskOf(fleet, summary.id).landings[0]?.state === "merged");
  check("6. the third pull request follows the same way and main holds all the work", contentOn(shop, "main", "stock.txt").includes("amount: 2") && ["report.txt", "summary.txt"].every((file) => contentOn(shop, "main", file) !== "") && forcedUpdatesOf(shop, summaryPr.head).forced === 0, `#${summaryPr.number}: ${pullRequestOf(fleet, summary.id).state}\nmain: ${git(shop.origin, "ls-tree", "--name-only", "main").replaceAll("\n", ", ")}\nstock.txt on main: ${contentOn(shop, "main", "stock.txt").split("\n").filter(Boolean).join(" / ")}`);
  await closeChainFleet(fleet);
}

async function checkMergeConflictPath(): Promise<void> {
  const fleet = await startChainFleet(join(work, "conflict"));
  const { shop, developers } = fleet;
  developers.set("Price", (path) => writeFileSync(join(path, "price.txt"), "price: 1\n"));
  developers.set("Discount", (path) => writeFileSync(join(path, "price.txt"), "price: 1 with discount\n"));
  const price = await addTask(fleet, { title: "Price", workflowId: "full" });
  const discount = await addTask(fleet, { title: "Discount", workflowId: "full", dependsOn: [price.id] });
  await untilDone(fleet, discount.id);
  const discountPr = pullRequestOf(fleet, discount.id);
  const pricePr = pullRequestOf(fleet, price.id);
  const fixTitle = `Resolve conflicts of PR #${discountPr.number} with main`;
  let conflictText = "";
  developers.set(fixTitle, (path) => {
    conflictText = readFileSync(join(path, "price.txt"), "utf8");
    writeFileSync(join(path, "price.txt"), "price: 5 with discount\n");
  });
  pushAsPerson(shop, pricePr.head, { "price.txt": "price: 5\n" }, "fix: raise the price");
  squashMergeAsPerson(shop, pricePr);
  await waitUntil(fleet, "the conflict to be fixed and Discount moved to main", () => taskOf(fleet, discount.id).stack === null);
  const moved = pullRequestOf(fleet, discount.id);
  const pushes = forcedUpdatesOf(shop, moved.head);
  check("6. when the move conflicts, a fix task resolves it and the pull request still reaches the target branch", conflictText.includes("<<<<<<<") && moved.base === "main" && contentOn(shop, moved.head, "price.txt") === "price: 5 with discount" && pushes.forced === 0, `fix task: ${fixTitle}\nthe conflict it got: ${conflictText.trim().split("\n").join(" / ")}\nprice.txt now: ${contentOn(shop, moved.head, "price.txt")}; target branch ${moved.base}; ${pushes.forced} forced updates`);
  squashMergeAsPerson(shop, moved);
  check("6. and it merges", contentOn(shop, "main", "price.txt") === "price: 5 with discount", `main: ${contentOn(shop, "main", "price.txt")}`);
  await closeChainFleet(fleet);
}

async function checkWaits(): Promise<void> {
  const fleet = await startChainFleet(join(work, "waits"));
  const { shop, web } = fleet;
  const first = await addTask(fleet, { title: "First" });
  const second = await addTask(fleet, { title: "Second" });
  const createdId = await withMcpServer(fleet, async (client) => {
    const answer = JSON.parse(await client.call("create_task", { repository: "shop", title: "Released", description: "Use what First released.", workflow: "Quick", risk: "low", depends_on: [first.id], wait_for_merge: true })) as { taskId: string };
    const read = JSON.parse(await client.call("get_task", { task_id: answer.taskId })) as { waitForMerge?: boolean };
    check("2. a task created through MCP keeps wait_for_merge", read.waitForMerge === true, `get_task: waitForMerge=${read.waitForMerge}`);
    return answer.taskId;
  });
  const released = fleet.orchestrator.listTasks().find((task) => task.id === createdId);
  if (!released) throw new Error(`create_task answered with ${createdId}`);
  const page = await addTask(fleet, { title: "Page", homeProjectId: WEB, dependsOn: [first.id] });
  const both = await addTask(fleet, { title: "Both", dependsOn: [first.id, second.id] });
  const onDev = await addTask(fleet, { title: "On dev", targetBranch: OTHER_TARGET, dependsOn: [first.id] });
  const plain = await addTask(fleet, { title: "Plain", dependsOn: [first.id] });
  await untilDone(fleet, first.id);
  await untilDone(fleet, second.id);
  await untilDone(fleet, plain.id);
  await letItSettle(fleet);
  const firstState = pullRequestOf(fleet, first.id).state;
  const cases = [["2. a task that asks to wait for the merge waits", released.id, [first.id]], ["2. a task in another repository waits for the merge", page.id, [first.id]], ["2. a task with two earlier branches that are not one chain waits for the merge", both.id, [first.id, second.id]]] as const;
  for (const [name, id, earlier] of cases) check(name, firstState === "OPEN" && isWaitingForMergeOf(taskOf(fleet, id), earlier), waitingStateOf(fleet, id));
  check("3. a task with another target branch waits for the merge", isWaitingForMergeOf(taskOf(fleet, onDev.id), [first.id]), `"First" goes into ${pullRequestOf(fleet, first.id).base}, "On dev" goes into ${taskOf(fleet, onDev.id).targetBranch}\n${waitingStateOf(fleet, onDev.id)}`);
  squashMergeAsPerson(shop, pullRequestOf(fleet, second.id));
  await waitUntil(fleet, "the merge of Second to be seen", () => taskOf(fleet, second.id).landings[0]?.state === "merged");
  await letItSettle(fleet);
  check("2. with only one of the two branches merged, it still waits for the other", isWaitingForMergeOf(taskOf(fleet, both.id), [first.id]) && !filesOn(shop, pullRequestOf(fleet, first.id).head).includes("second.txt"), `Second: ${pullRequestOf(fleet, second.id).state}, First: ${pullRequestOf(fleet, first.id).state}\nfiles on the branch of First: ${filesOn(shop, pullRequestOf(fleet, first.id).head).join(", ")}\n${waitingStateOf(fleet, both.id)}\nfiles "Both" saw: ${seenBy(fleet, "Both")?.files.join(", ") ?? "not started"}`);
  squashMergeAsPerson(shop, pullRequestOf(fleet, first.id));
  for (const id of [released.id, page.id, both.id, onDev.id]) await untilDone(fleet, id);
  const bases = [["Released", pullRequestOf(fleet, released.id).base], ["Page", pullRequestOf(fleet, page.id, web).base], ["Both", pullRequestOf(fleet, both.id).base], ["On dev", pullRequestOf(fleet, onDev.id).base]];
  check("2. once merged, they start from the target branch", bases.every(([title, base]) => base === (title === "On dev" ? OTHER_TARGET : "main")) && sameList(seenBy(fleet, "Both")?.files ?? [], ["app.txt", "first.txt", "second.txt"]), `${bases.map(([title, base]) => `${title} -> ${base}`).join(", ")}\nfiles "Both" saw: ${seenBy(fleet, "Both")?.files.join(", ")}`);
  const third = await addTask(fleet, { title: "Third" });
  const fourth = await addTask(fleet, { title: "Fourth", dependsOn: [first.id, third.id] });
  await untilDone(fleet, fourth.id);
  const [thirdPr, fourthPr] = [pullRequestOf(fleet, third.id), pullRequestOf(fleet, fourth.id)];
  check("1. a task runs on an open pull request whose branch already holds the other, merged task", thirdPr.state === "OPEN" && fourthPr.base === thirdPr.head && ["first.txt", "third.txt"].every((file) => seenBy(fleet, "Fourth")?.files.includes(file)), `First: merged, Third: ${thirdPr.state}\nbase of #${fourthPr.number}: ${fourthPr.base}\nfiles "Fourth" saw: ${seenBy(fleet, "Fourth")?.files.join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkUnfinishedEarlierTask(): Promise<void> {
  const fleet = await startChainFleet(join(work, "unfinished"), (shop) => {
    openPullRequest(shop, 1, "Draft work", "Not ready.", { draft: true });
    const at = new Date().toISOString();
    return [makeTask({ id: "draft", homeProjectId: SHOP, title: "Draft work", stage: "done", createdAt: at, updatedAt: at, landings: [{ projectId: SHOP, branch: "feat/pr-1", prUrl: urlOf(1), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] })];
  });
  const afterDraft = await addTask(fleet, { title: "After draft", dependsOn: ["draft"] });
  let release: () => void = () => undefined;
  fleet.developers.set("Stopped work", () => new Promise((done) => (release = () => done())));
  const stopped = await addTask(fleet, { title: "Stopped work" });
  const afterStopped = await addTask(fleet, { title: "After stopped", dependsOn: [stopped.id] });
  await waitUntil(fleet, "the work to start", () => seenBy(fleet, "Stopped work") !== undefined);
  await fleet.orchestrator.stopTasks([stopped.id]);
  release();
  await letItSettle(fleet);
  const isIdle = (id: string) => taskOf(fleet, id).stage === "backlog" && taskOf(fleet, id).devRunIds.length === 0;
  check("4. the earlier task only has a draft pull request: the later task does not run", isIdle(afterDraft.id) && taskOf(fleet, "draft").landings[0]?.pullRequest?.isDraft === true, `earlier: stage=${taskOf(fleet, "draft").stage} draft=${taskOf(fleet, "draft").landings[0]?.pullRequest?.isDraft}\nlater: ${waitingStateOf(fleet, afterDraft.id)}`);
  check("4. the earlier task stopped: the later task does not run", isIdle(afterStopped.id) && taskOf(fleet, stopped.id).stage === "failed", `earlier: stage=${taskOf(fleet, stopped.id).stage}\nlater: ${waitingStateOf(fleet, afterStopped.id)}`);
  changePullRequest(fleet.shop, 1, { draft: false });
  await fleet.orchestrator.reviewPullRequestsNow(undefined);
  await untilDone(fleet, afterDraft.id);
  check("4. it runs once the pull request is ready for review", seenBy(fleet, "After draft")?.files.includes("feature-1.txt") === true, `files it saw: ${seenBy(fleet, "After draft")?.files.join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkNewCommitWhileWorking(): Promise<void> {
  const fleet = await startChainFleet(join(work, "new-commit"));
  let release: () => void = () => undefined;
  fleet.developers.set("Later", (path) => {
    writeFileSync(join(path, "later.txt"), "later\n");
    return new Promise((done) => (release = () => done()));
  });
  const earlier = await addTask(fleet, { title: "Earlier" });
  const later = await addTask(fleet, { title: "Later", dependsOn: [earlier.id] });
  await waitUntil(fleet, "Later to work", () => seenBy(fleet, "Later") !== undefined);
  const earlierPr = pullRequestOf(fleet, earlier.id);
  const commit = pushAsPerson(fleet.shop, earlierPr.head, { "extra.txt": "added while Later was working\n" }, "fix: add the missing part");
  release();
  await untilDone(fleet, later.id);
  const laterPr = pullRequestOf(fleet, later.id);
  const isContained = git(fleet.shop.origin, "merge-base", commit, `refs/heads/${laterPr.head}`) === commit;
  check("7. a commit added to the earlier pull request is in the later branch when its pull request opens", !seenBy(fleet, "Later")?.files.includes("extra.txt") && isContained && sameList(filesShownIn(fleet.shop, laterPr.number), ["later.txt"]), `files "Later" saw at the start: ${seenBy(fleet, "Later")?.files.join(", ")}\nextra.txt on ${laterPr.head}: ${contentOn(fleet.shop, laterPr.head, "extra.txt")}\ncommit ${commit.slice(0, 8)} is in the branch: ${isContained}\nfiles of #${laterPr.number}: ${filesShownIn(fleet.shop, laterPr.number).join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkClosedEarlierPullRequest(): Promise<void> {
  const fleet = await startChainFleet(join(work, "closed"));
  const { shop, orchestrator } = fleet;
  const earlier = await addTask(fleet, { title: "Base work", workflowId: "full" });
  const later = await addTask(fleet, { title: "Next work", workflowId: "full", dependsOn: [earlier.id] });
  await untilDone(fleet, later.id);
  let release: () => void = () => undefined;
  fleet.developers.set("Still working", () => new Promise((done) => (release = () => done())));
  const working = await addTask(fleet, { title: "Still working", dependsOn: [earlier.id] });
  await waitUntil(fleet, "Still working to start", () => seenBy(fleet, "Still working") !== undefined);
  const earlierPr = pullRequestOf(fleet, earlier.id);
  const laterPr = pullRequestOf(fleet, later.id);
  ciPasses(fleet, later.id);
  changePullRequest(shop, earlierPr.number, { state: "CLOSED" });
  await waitUntil(fleet, "both later tasks to stop", () => [later.id, working.id].every((id) => taskOf(fleet, id).stage === "failed"));
  release();
  await runReviewWorker(fleet);
  await letItSettle(fleet, 5);
  const board = boardOf(fleet);
  const stopped = taskOf(fleet, later.id);
  const shownReason = personActionOf(stopped, board) ?? "";
  const hasChoices = ["1)", "2)", "3)"].every((choice) => shownReason.includes(choice));
  check("8. the later task needs a person, naming the closed pull request and the choices", shownReason.includes(urlOf(earlierPr.number)) && hasChoices, `stage=${stopped.stage} board group=${groupKeyOf(stopped, board)}\n--- shown to the user ---\n${shownReason}\n---`);
  check("8. a later task that was still working stops the same way", taskOf(fleet, working.id).needsPerson?.includes(urlOf(earlierPr.number)) === true && taskOf(fleet, working.id).landings.length === 0, `stage=${taskOf(fleet, working.id).stage} pull requests=${taskOf(fleet, working.id).landings.length}`);
  check("8. it is not merged", pullRequestOf(fleet, later.id).state === "OPEN" && reviewOf(fleet, later.id)?.decision !== "merged", `#${laterPr.number}: ${pullRequestOf(fleet, later.id).state}; worker decision=${reviewOf(fleet, later.id)?.decision}`);
  const refusal = await orchestrator.startTasks([later.id]).then(() => "started", (error: unknown) => (error instanceof Error ? error.message : String(error)));
  check("8. Resume is refused while the pull request stays closed", refusal.includes(urlOf(earlierPr.number)) && taskOf(fleet, later.id).stage === "failed", refusal.split("\n")[0] ?? "");
  changePullRequest(shop, earlierPr.number, { state: "OPEN" });
  await orchestrator.startTasks([later.id]);
  await letItSettle(fleet, 3);
  check("8. after the pull request is reopened, Resume puts the task back to waiting for its merge", taskOf(fleet, later.id).stage === "done" && taskOf(fleet, later.id).stack?.closedAt === null && pullRequestOf(fleet, later.id).number === laterPr.number, `stage=${taskOf(fleet, later.id).stage} needsPerson=${taskOf(fleet, later.id).needsPerson} pull request=#${pullRequestOf(fleet, later.id).number}`);
  changePullRequest(shop, earlierPr.number, { state: "CLOSED" });
  changePullRequest(shop, laterPr.number, { state: "CLOSED" });
  await waitUntil(fleet, "the task to stop again", () => taskOf(fleet, later.id).stage === "failed" && Boolean(taskOf(fleet, later.id).stack?.closedAt));
  const bothClosed = taskOf(fleet, later.id).needsPerson ?? "";
  check("8. when GitHub closed the later pull request too, the reason names both", [earlierPr, laterPr].every((entry) => bothClosed.includes(urlOf(entry.number))), bothClosed.split("\n")[1] ?? "");
  const commit = pushAsPerson(shop, "main", { "base-work.txt": "Base work\n" }, "feat: base work done by hand");
  await orchestrator.closeTaskDoneElsewhere({ taskId: earlier.id, commit, closedBy: "app-user" });
  changePullRequest(shop, laterPr.number, { state: "OPEN" });
  await orchestrator.startTasks([later.id]);
  await waitUntil(fleet, "the task to move to main", () => taskOf(fleet, later.id).stage === "done" && taskOf(fleet, later.id).stack === null);
  const movedPr = pullRequestOf(fleet, later.id);
  check("8. marking the earlier task done elsewhere and Resume moves the pull request to the target branch", movedPr.base === "main" && sameList(filesShownIn(shop, movedPr.number), ["next-work.txt"]) && forcedUpdatesOf(shop, movedPr.head).forced === 0, `#${movedPr.number} into ${movedPr.base}: ${filesShownIn(shop, movedPr.number).join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkPassAfterClosedEarlierPullRequest(): Promise<void> {
  const fleet = await startChainFleet(join(work, "passed"));
  const { shop, orchestrator, developers } = fleet;
  const releases: Array<() => void> = [];
  const writeThenWait = (file: string) => (path: string) => {
    writeFileSync(join(path, file), "half done\n");
    return new Promise<void>((done) => void releases.push(done));
  };
  developers.set("Half work", writeThenWait("half-work.txt"));
  developers.set("Unfinished work", writeThenWait("unfinished-work.txt"));
  const earlier = await addTask(fleet, { title: "Base work", workflowId: "full" });
  const opened = await addTask(fleet, { title: "Opened work", workflowId: "full", dependsOn: [earlier.id] });
  await untilDone(fleet, opened.id);
  const half = await addTask(fleet, { title: "Half work", dependsOn: [earlier.id] });
  const unfinished = await addTask(fleet, { title: "Unfinished work", dependsOn: [earlier.id] });
  await waitUntil(fleet, "both developers to start", () => releases.length === 2);
  const laterIds = [opened.id, half.id, unfinished.id];
  const earlierPr = pullRequestOf(fleet, earlier.id);
  const openedPr = pullRequestOf(fleet, opened.id);
  changePullRequest(shop, earlierPr.number, { state: "CLOSED" });
  await waitUntil(fleet, "the later tasks to stop", () => laterIds.every((id) => taskOf(fleet, id).stage === "failed"));
  releases.forEach((release) => release());
  await letItSettle(fleet, 5);

  const refusals = await Promise.all([opened.id, half.id].map((id) => orchestrator.passTask(id).then(() => "passed", (error: unknown) => (error instanceof Error ? error.message : String(error)))));
  check("14. Pass is refused while the earlier pull request stays closed", refusals.every((refusal) => refusal.includes(urlOf(earlierPr.number))) && [opened.id, half.id].every((id) => taskOf(fleet, id).stage === "failed" && taskOf(fleet, id).passedSteps.length === 0), refusals.map((refusal) => refusal.split("\n")[0]).join("\n"));

  changePullRequest(shop, earlierPr.number, { state: "OPEN" });
  await orchestrator.passTask(opened.id);
  await orchestrator.passTask(half.id);
  await Reflect.get(orchestrator, "taskCoordinator").landUnfinished(unfinished.id, "the rescues are used up.");
  const describe = (id: string) => `${taskOf(fleet, id).title}: stage=${taskOf(fleet, id).stage} closedAt=${taskOf(fleet, id).stack?.closedAt} #${pullRequestOf(fleet, id).number} into ${pullRequestOf(fleet, id).base}`;
  check("14. once it is reopened, a passed task and one opened unfinished are done and follow it again", laterIds.every((id) => taskOf(fleet, id).stage === "done" && taskOf(fleet, id).stack?.closedAt === null && pullRequestOf(fleet, id).base === earlierPr.head), laterIds.map(describe).join("\n"));
  check("14. Pass keeps the pull request that was already open", pullRequestOf(fleet, opened.id).number === openedPr.number && readLedger(shop).filter((entry) => entry.head === openedPr.head).length === 1, describe(opened.id));

  squashMergeAsPerson(shop, pullRequestOf(fleet, earlier.id));
  await waitUntil(fleet, "the later tasks to move to main", () => laterIds.every((id) => taskOf(fleet, id).stack === null));
  check("14. after the earlier merge every later pull request goes into the target branch with only its own file", laterIds.every((id) => pullRequestOf(fleet, id).base === "main" && filesShownIn(shop, pullRequestOf(fleet, id).number).length === 1), laterIds.map((id) => `${describe(id)}: ${filesShownIn(shop, pullRequestOf(fleet, id).number).join(", ")}`).join("\n"));
  for (const id of [opened.id, half.id]) ciPasses(fleet, id);
  await runReviewWorker(fleet);
  await waitUntil(fleet, "Opened work to be merged", () => taskOf(fleet, opened.id).landings[0]?.state === "merged");
  const halfReview = reviewOf(fleet, half.id);
  check("14. PR Reviewer Worker merges the finished one and leaves the one with skipped steps to a person, without waiting for the earlier one", pullRequestOf(fleet, opened.id).state === "MERGED" && halfReview?.decision === "needs-human" && !halfReview.reasons.join(" ").includes(urlOf(earlierPr.number)), `Opened work: ${pullRequestOf(fleet, opened.id).state}\nHalf work: ${halfReview?.decision} ${JSON.stringify(halfReview?.reasons)}`);
  squashMergeAsPerson(shop, pullRequestOf(fleet, half.id));
  check("14. the code of both passed tasks reaches the target branch", ["base-work.txt", "opened-work.txt", "half-work.txt"].every((file) => filesOn(shop, "main").includes(file)), `main: ${filesOn(shop, "main").join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkSubTasks(): Promise<void> {
  const fleet = await startChainFleet(join(work, "sub-tasks"));
  const parent = await addTask(fleet, { title: "Feature", integrationBranch: "feat/feature", goal: "both parts work together" });
  const one = await addTask(fleet, { title: "Part one", workflowId: "full", parentId: parent.id });
  const two = await addTask(fleet, { title: "Part two", workflowId: "full", parentId: parent.id, dependsOn: [one.id] });
  await untilDone(fleet, parent.id);
  const ledger = readLedger(fleet.shop);
  const parts = [one, two].map((part) => taskOf(fleet, part.id));
  const history = git(fleet.shop.origin, "log", "--first-parent", "--format=%s", "refs/heads/feat/feature");
  check("12. two sub-tasks still run one after the other through the shared branch, without pull requests", seenBy(fleet, "Part two")?.files.includes("part-one.txt") === true && parts.every((part) => part.landings.every((landing) => landing.state === "merged" && landing.prUrl === null)) && ledger.length === 1 && ledger[0]?.head === "feat/feature", `files "Part two" saw: ${seenBy(fleet, "Part two")?.files.join(", ")}\nshared branch: ${history.replaceAll("\n", " | ")}\npull requests: ${ledger.map((entry) => `${entry.head} -> ${entry.base}`).join(", ")}`);
  await closeChainFleet(fleet);
}

async function checkGuide(): Promise<void> {
  const fleet = await startChainFleet(join(work, "guide"));
  const tools = await withMcpServer(fleet, (client) => client.tools());
  for (const name of ["create_task", "update_task"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    const [dependsOn = "", waitForMerge = ""] = [tool?.inputSchema.properties.depends_on?.description, tool?.inputSchema.properties.wait_for_merge?.description];
    check(`11. ${name} describes the new rules`, /one task/.test(tool?.description ?? "") === (name === "create_task") && dependsOn.includes("finished") && waitForMerge.includes("only when"), `description: ${tool?.description}\ndepends_on: ${dependsOn}\nwait_for_merge: ${waitForMerge}`);
  }
  const passage = readFileSync(GUIDE, "utf8").split("\n").filter((line) => /Split only unrelated outcomes|wait_for_merge|starts as soon as/.test(line));
  check("11. the task writing guide says the same", passage.some((line) => line.includes("one parent task")) && passage.some((line) => line.includes("only when the merged version is truly needed")), passage.join("\n"));
  await closeChainFleet(fleet);
}

async function checkOldData(): Promise<void> {
  const filePath = join(work, "old-state.json");
  const at = "2026-12-01T08:00:00.000Z";
  const { waitForMerge: _waitForMerge, stack: _stack, dependencyWait: _dependencyWait, ...old } = makeTask({ id: "old", homeProjectId: SHOP, title: "Old task", stage: "backlog", dependsOn: ["older"], createdAt: at, updatedAt: at });
  writeFileSync(filePath, JSON.stringify({ projects: [{ id: SHOP, name: "shop", repoPath: "C:/repos/shop" }], runs: [], tasks: [old] }));
  const isMissing = !/waitForMerge|"stack"|dependencyWait/.test(readFileSync(filePath, "utf8"));
  const [loaded] = (await new StateStore(filePath).load()).tasks;
  check("13. a file from an older version opens and its tasks do not wait for the merge", isMissing && loaded?.waitForMerge === false && loaded.stack === null && loaded.dependencyWait === null && loaded.dependsOn[0] === "older", `new fields in the file: ${isMissing ? "none" : "some"}\nread: ${JSON.stringify({ title: loaded?.title, dependsOn: loaded?.dependsOn, waitForMerge: loaded?.waitForMerge, stack: loaded?.stack, dependencyWait: loaded?.dependencyWait })}`);
}

const SCENARIOS: Record<string, () => Promise<void>> = { chain: checkChainAndMerge, conflict: checkMergeConflictPath, waits: checkWaits, unfinished: checkUnfinishedEarlierTask, commit: checkNewCommitWhileWorking, closed: checkClosedEarlierPullRequest, passed: checkPassAfterClosedEarlierPullRequest, parts: checkSubTasks, guide: checkGuide, old: checkOldData };
const wanted = process.argv.slice(2);
setTimeout(() => {
  console.log("FAIL the whole check took too long");
  process.exit(1);
}, WHOLE_CHECK_DEADLINE_MS).unref();

for (const [name, run] of Object.entries(SCENARIOS)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  console.log(`\n== ${name}`);
  try {
    await run();
  } catch (error) {
    check(`${name} ran to its end`, false, error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
}
await deleteTemporaryFolder(work);
const failed = results.filter((passed) => !passed).length;
console.log(`\n${results.length - failed}/${results.length} checks passed in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed > 0 ? 1 : 0);
