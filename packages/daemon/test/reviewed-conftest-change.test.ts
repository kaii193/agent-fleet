import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_ANTI_STUCK, isExistingTestChange, setupTodosOf, standingOf, suspectTodoOf, type PullRequestReview, type PullRequestStandingInput, type Task, type WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filesNamedIn } from "../src/handover-gate.ts";
import type { OpenPullRequest, PullRequestSource, SquashMerge } from "../src/pr-reviewer.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";
import { systemLandingGit } from "../src/task-landing.ts";
import { createRepository, git } from "./fixtures/done-elsewhere.ts";
import { createFleetIn, createStateWithTasks } from "./fixtures/fleet.ts";

const URL = "https://fake.invalid/pr/1";
const CRITERION = "Khách thấy tổng tiền — Proof: `pytest`";
const CONFTEST = "tests/conftest.py";
const CART_TEST = "tests/test_cart.py";
const CI_CONFTEST = ".github/scripts/conftest.py";
const CI_ACTION_CONFTEST = ".github/actions/report/conftest.py";
const WAIT = { timeout: 20_000 };
// Real git takes seconds on a busy machine. The limit is above WAIT, so a wait that fails names what it waited for.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };

type DiffKind = "new" | "deleted" | "changed";
type Change = readonly [path: string, kind: DiffKind];
const diffOf = ([path, kind]: Change) => `diff --git a/${path} b/${path}\n${kind === "changed" ? "" : `${kind} file mode 100644\n`}index 111..222\n`;
const linesOf = (changes: readonly Change[], measuring: string[] = []) => suspectChangesOf(changes.map(diffOf).join(""), "demo", measuring);
const BOTH: Change[] = [[CONFTEST, "changed"], [CART_TEST, "changed"]];
// Written out, because this is the text older versions saved and it must stay readable.
const CONFTEST_LINE = `demo: \`${CONFTEST}\` (CI or test config changed)`;
const CONFTEST_BOX = suspectTodoOf(CONFTEST_LINE);
const CART_BOX = suspectTodoOf(`demo: \`${CART_TEST}\` (existing test changed)`);

const provenTask = (changes: Partial<Task>): Partial<Task> => ({
  id: "shop-task",
  title: "Thêm giỏ hàng",
  stage: "done",
  isChecked: true,
  criteria: [CRITERION],
  reviewVerdict: "clear",
  proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "pytest", detail: "" }],
  landings: [{ projectId: "p1", branch: "cart", prUrl: URL, autoMerge: false, state: "open", note: null }],
  ...changes,
});
const bodyWith = (boxes: readonly string[]) => `Thêm giỏ hàng.\n\n## Cần người làm\n\n${boxes.map((box) => `- [ ] ${box}`).join("\n")}\n`;
const reportOf = (confirmed: readonly string[], verdict = "clear") => `# Review\n\n## Important\nNone\n\n## Manual checks done\n${confirmed.map((check) => `- ${check}\n  Chỉ thêm một fixture; mọi phép kiểm cũ còn nguyên.`).join("\n")}\n\nSummary: Ổn.\nVerdict: ${verdict}\n`;

const OLD_FILES = [CONFTEST, CART_TEST, CI_CONFTEST, CI_ACTION_CONFTEST, ".github/workflows/ci.yml", "pytest.ini", "tox.ini", "vitest.config.ts"];
let work: string;
let commitCount = 0;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-reviewed-conftest-"));
});
// Waits without blocking: a git process this one started may still hold the folder.
afterEach(() => vi.waitFor(() => rmSync(work, { recursive: true, force: true }), WAIT));

function writeIn(repo: string, path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function commitAll(repo: string, branch: string): string {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "change");
  git(repo, "push", "-q", "origin", branch);
  return git(repo, "rev-parse", "HEAD");
}

function pushChanges(repo: string, changes: readonly Change[]): string {
  for (const [path, kind] of changes) {
    if (kind === "deleted") rmSync(join(repo, path));
    else writeIn(repo, path, `change ${++commitCount} of ${path}\n`);
  }
  return commitAll(repo, "cart");
}

interface Opening {
  task?: Partial<Task>;
  listed?: Partial<OpenPullRequest>;
  recorded?: readonly string[];
  // What pr-reviews.json of the older version holds for this pull request.
  saved?: Partial<PullRequestReview>;
  change?: (repo: string) => string;
}

// The pull request is a real branch, because the worker reads what it holds at its head commit.
async function openPullRequest(changes: readonly Change[], { task = {}, listed = {}, recorded = linesOf(changes), saved, change = (repo) => pushChanges(repo, changes) }: Opening = {}) {
  const shop = createRepository(work, "shop");
  for (const path of OLD_FILES) writeIn(shop, path, `old ${path}\n`);
  commitAll(shop, "main");
  git(shop, "checkout", "-q", "-b", "cart");
  const headSha = change(shop);
  const boxes = recorded.map(suspectTodoOf);
  if (saved) writeFileSync(join(work, "pr-reviews.json"), JSON.stringify([savedReview(headSha, recorded, saved)]));

  const seeded = await createStateWithTasks(join(work, "tasks"), [provenTask({ suspectChanges: [...recorded], ...task })]);
  const state = { ...seeded, projects: seeded.projects.map((project) => ({ ...project, repoPath: shop })), repositorySettings: seeded.repositorySettings.map((settings) => ({ ...settings, landing: "pr-auto-merge" as const, antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false } })) };
  const onGitHub: OpenPullRequest = { number: 1, title: "Thêm giỏ hàng", url: URL, body: bodyWith(boxes), headRef: "cart", headSha, baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: [CONFTEST], ...listed };
  const merges: SquashMerge[] = [];
  const source: PullRequestSource = {
    listMine: async () => [{ ...onGitHub }],
    failureLog: async () => "test failed",
    squashMerge: async (_repoPath, merge) => void merges.push(merge),
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body: onGitHub.body, isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  let isGitHubDown = false;
  const fetchTarget: typeof systemLandingGit.fetchTarget = async (...given) => (isGitHubDown ? Promise.reject(new Error("no connection")) : systemLandingGit.fetchTarget(...given));
  const fleet = await createFleetIn(join(work, "tasks"), { store: { load: async () => state, save: async () => undefined }, pullRequests: { source, intervalMinutes: 0, dataDir: work }, landingGit: { fetchTarget }, writeFixTask: async () => ({ canFix: true, blocker: null, title: "Repair", description: `Repair it.\n\nDone when:\n- ${CRITERION}`, goal: null }), rescueTask: async () => Promise.reject(new Error("No rescue is expected")), maxConcurrentRuns: 4 });
  const { orchestrator, started } = fleet;
  const review = (): PullRequestReview => {
    const found = orchestrator.listPullRequestReviews()[0];
    if (!found) throw new Error("The pull request is not known");
    return found;
  };
  const poll = () => orchestrator.reviewPullRequestsNow(undefined);
  const reviewRuns = () => started.filter(({ input }) => input.prompt.includes("You review GitHub pull request"));
  let ended = 0;
  // Waits for the next review run the worker starts and ends it with this report.
  const endReview = async (report: string): Promise<string> => {
    await vi.waitFor(() => expect(reviewRuns().length).toBeGreaterThan(ended), WAIT);
    const run = reviewRuns()[ended++];
    const reportPath = /Write your report to exactly (.+?\.md)\./.exec(run?.input.prompt ?? "")?.[1];
    if (!run || !reportPath) throw new Error("The prompt names no report file");
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, report);
    run.succeed();
    await vi.waitFor(() => expect(review().reviewRunId).toBeNull(), WAIT);
    await poll();
    return run.input.prompt;
  };
  const shownOf = (known: PullRequestReview) => {
    const worker = orchestrator.listWorkers().find(({ id }) => id === WORKER.id) ?? null;
    const input: PullRequestStandingInput = { url: URL, projectId: "p1", review: known, landing: null, worker, fixTasks: [], rescuerActs: false };
    return { kind: standingOf(input).kind, toConfirm: setupTodosOf(input) };
  };
  const before = orchestrator.listPullRequestReviews()[0];
  const setGitHubDown = (isDown: boolean) => void (isGitHubDown = isDown);
  const start = async () => {
    await orchestrator.saveWorkerSettings(WORKER);
    await poll();
  };
  return { onGitHub, merges, before, review, poll, start, endReview, reviewRuns, headSha, shownOf, setGitHubDown, push: (later: readonly Change[]) => pushChanges(shop, later) };
}

async function openStarted(changes: readonly Change[], opening: Opening = {}) {
  const fleet = await openPullRequest(changes, opening);
  await fleet.start();
  return fleet;
}

function savedReview(headSha: string, lines: readonly string[], changes: Partial<PullRequestReview>): object {
  const reasons = ["PR sửa 1 file cấu hình CI hoặc test", "Cần bạn xem rồi merge"];
  return { id: "p1#1", projectId: "p1", repository: "demo", number: 1, title: "Thêm giỏ hàng", url: URL, baseRef: "main", headRef: "cart", headSha, isDraft: false, labels: [], checks: "passing", failingChecks: [], mergeable: "MERGEABLE", protectedPaths: [], manualChecks: lines.map(suspectTodoOf), manualChecksDone: [], reviewedSha: headSha, reviewRunId: null, reviewVerdict: "clear", reviewSummary: "Ổn.", reviewPath: null, reviewError: null, decision: "needs-human", reasons, checkedAt: "2026-12-27T08:00:00.000Z", headChanges: { sha: headSha, baseRef: "main", lines }, ...changes };
}

describe("a pull request that changed conftest.py and an old test", () => {
  it("is merged once the review of its head commit confirmed both", async () => {
    const { endReview, headSha, merges, review } = await openStarted(BOTH);
    expect(merges).toEqual([]);

    await endReview(reportOf([CONFTEST_BOX, CART_BOX]));

    expect(merges).toMatchObject([{ url: URL, headSha }]);
    expect(review().decision).toBe("merged");
  });

  it("is merged too when conftest.py has no box in the description", async () => {
    const { endReview, merges } = await openStarted(BOTH, { recorded: [] });

    const prompt = await endReview(reportOf([CONFTEST_BOX, CART_BOX]));

    expect(prompt).toContain(`- ${CONFTEST_BOX}`);
    expect(merges).toHaveLength(1);
  });

  it("waits for a person when the review did not confirm conftest.py", async () => {
    const { endReview, merges, review } = await openStarted(BOTH);

    await endReview(reportOf([CART_BOX]));

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining(CONFTEST), expect.anything()] });
    expect(merges).toEqual([]);
  });

  it("waits for a person when the confirmation belongs to an older commit", async () => {
    const { endReview, merges, onGitHub, poll, push, review } = await openStarted(BOTH);
    onGitHub.checks = "pending";
    await endReview(reportOf([CONFTEST_BOX, CART_BOX]));
    expect(review()).toMatchObject({ decision: "waiting", manualChecksDone: [CONFTEST_BOX, CART_BOX] });

    const headSha = push([[CONFTEST, "changed"]]);
    Object.assign(onGitHub, { headSha, checks: "passing" });
    await poll();
    expect(review()).toMatchObject({ decision: "reviewing", manualChecksDone: [] });
    await endReview(reportOf([CART_BOX]));

    expect(review()).toMatchObject({ decision: "needs-human", headSha, reviewedSha: headSha });
    expect(merges).toEqual([]);
  });

  it("is not merged while the review blocks it, whatever it confirmed", async () => {
    const { endReview, merges, review } = await openStarted(BOTH);

    await endReview(reportOf([CONFTEST_BOX, CART_BOX], "blocking"));

    expect(review().decision).toBe("blocked");
    expect(merges).toEqual([]);
  });

  it("waits for a person when no CI ran the tests again", async () => {
    const { endReview, merges, review } = await openStarted(BOTH, { listed: { checks: "none" } });

    await endReview(reportOf([CONFTEST_BOX, CART_BOX]));

    expect(review().decision).toBe("needs-human");
    expect(review().reasons.join(" ")).toContain("không có CI nào chạy lại test");
    expect(merges).toEqual([]);
  });
});

const RUNS_CONFTEST: Partial<Task> = { acceptance: [`pytest ${CONFTEST}`] };
const CONFIG_CHANGED = "sửa 1 file cấu hình CI hoặc test";
const RUN_BY_ACCEPTANCE = "sửa 1 file do lệnh nghiệm thu chạy";
const PERSON_ONLY: Array<[what: string, change: Change, measured: string[], task: Partial<Task>, reason: string]> = [
  ["conftest.py was deleted", [CONFTEST, "deleted"], [], {}, "xoá 1 file cấu hình CI hoặc test"],
  ["a file in .github/ changed", [".github/workflows/ci.yml", "changed"], [], {}, CONFIG_CHANGED],
  ["a conftest.py in .github/scripts/ changed", [CI_CONFTEST, "changed"], [], {}, CONFIG_CHANGED],
  ["a conftest.py in .github/actions/ changed", [CI_ACTION_CONFTEST, "changed"], [], {}, CONFIG_CHANGED],
  ["pytest.ini changed", ["pytest.ini", "changed"], [], {}, CONFIG_CHANGED],
  ["tox.ini changed", ["tox.ini", "changed"], [], {}, CONFIG_CHANGED],
  ["vitest.config.ts changed", ["vitest.config.ts", "changed"], [], {}, CONFIG_CHANGED],
  ["an acceptance command runs the changed conftest.py", [CONFTEST, "changed"], [CONFTEST], RUNS_CONFTEST, RUN_BY_ACCEPTANCE],
  ["an acceptance command runs the changed conftest.py, saved with the old label", [CONFTEST, "changed"], [], RUNS_CONFTEST, RUN_BY_ACCEPTANCE],
];

describe("a pull request that still needs a person", () => {
  it.each(PERSON_ONLY)("when %s, even if the review lists every line as done", async (_what, change, measured, task, reason) => {
    const lines = linesOf([change], measured);
    const { endReview, headSha, merges, poll, review, reviewRuns } = await openStarted([change], { task, recorded: lines });

    await endReview(reportOf(lines.map(suspectTodoOf)));
    await poll();

    expect(review()).toMatchObject({ decision: "needs-human", reviewVerdict: "clear", reviewedSha: headSha, manualChecksDone: lines.map(suspectTodoOf) });
    expect(review().reasons.join(" · ")).toContain(reason);
    expect(merges).toEqual([]);
    expect(reviewRuns()).toHaveLength(1);
  });

  it("when conftest.py moved to another folder, although its box says changed", async () => {
    const change = (repo: string) => {
      git(repo, "mv", CONFTEST, "conftest.py");
      return commitAll(repo, "cart");
    };
    const { endReview, merges, review } = await openStarted([], { change, recorded: [CONFTEST_LINE] });

    await endReview(reportOf([CONFTEST_BOX]));

    expect(review().decision).toBe("needs-human");
    expect(review().reasons.join(" · ")).toContain("xoá 1 file cấu hình CI hoặc test");
    expect(merges).toEqual([]);
  });
});

const renameOf = (from: string, to: string) => `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

describe("what an agent may confirm", () => {
  it.each(["conftest.py", CONFTEST, "services/api/tests/conftest.py"])("a changed %s, which keeps its saved label", (path) => {
    const lines = linesOf([[path, "changed"]]);
    expect(lines).toEqual([`demo: \`${path}\` (CI or test config changed)`]);
    expect(lines.every(isExistingTestChange)).toBe(true);
    expect(lines.map(suspectTodoOf).every(isExistingTestChange)).toBe(true);
  });

  it.each(["tests/Conftest.py", "tests/my_conftest.py", "tests/conftest.pyi", "conftest.py/pytest.ini"])("never a changed %s, which is not the file pytest loads", (path) => {
    expect(isExistingTestChange(`demo: \`${path}\` (CI or test config changed)`)).toBe(false);
  });

  it.each([".github/conftest.py", CI_CONFTEST, CI_ACTION_CONFTEST])("never a changed %s, which is a file of the CI", (path) => {
    const lines = linesOf([[path, "changed"]]);
    expect(lines).toEqual([`demo: \`${path}\` (CI or test config changed)`]);
    expect([...lines, ...lines.map(suspectTodoOf)].some(isExistingTestChange)).toBe(false);
  });

  it.each([
    [CI_CONFTEST, CONFTEST, `demo: \`${CI_CONFTEST}\` (CI or test config deleted)`],
    [CONFTEST, CI_CONFTEST, `demo: \`${CONFTEST}\` (CI or test config deleted)`],
    [CONFTEST, "conftest.py", `demo: \`${CONFTEST}\` (CI or test config deleted)`],
    [CONFTEST, "tests/helpers.py", `demo: \`${CONFTEST}\` (CI or test config deleted)`],
    ["pytest.ini", "conftest.py", "demo: `pytest.ini` (CI or test config deleted)"],
    ["tests/tox.ini", CONFTEST, "demo: `tests/tox.ini` (CI or test config deleted)"],
  ])("never %s renamed to %s: it reads as deleted", (from, to, line) => {
    const lines = suspectChangesOf(renameOf(from, to), "demo");
    expect(lines).toEqual([line]);
    expect(lines.some(isExistingTestChange)).toBe(false);
  });

  it.each([`pytest ${CONFTEST}`, "pytest conftest"])("not a conftest.py that `%s` names", (command) => {
    expect(linesOf([[CONFTEST, "changed"]], filesNamedIn(command))).toEqual([`demo: \`${CONFTEST}\` (run by the task's acceptance command, and changed by the developer)`]);
  });

  it.each(["pytest", "pytest tests", `pytest ${CART_TEST}`])("still a conftest.py that `%s` only loads", (command) => {
    expect(linesOf([[CONFTEST, "changed"]], filesNamedIn(command))).toEqual([CONFTEST_LINE]);
  });

  it("no other config file gets another label when a command names it", () => {
    expect(linesOf([["vitest.config.ts", "changed"], [CONFTEST, "deleted"]], ["vitest.config.ts", CONFTEST])).toEqual(["demo: `vitest.config.ts` (CI or test config changed)", `demo: \`${CONFTEST}\` (CI or test config deleted)`]);
  });
});

describe("what the board asks of a person about a changed conftest.py", () => {
  const ONLY_CONFTEST: Change[] = [[CONFTEST, "changed"]];
  const NOTHING = { kind: "waiting", toConfirm: [] };

  it("is nothing while CI is running", async () => {
    const { review, shownOf } = await openStarted(ONLY_CONFTEST, { listed: { checks: "pending" } });
    expect(review()).toMatchObject({ decision: "waiting", manualChecks: [CONFTEST_BOX] });
    expect(shownOf(review())).toEqual(NOTHING);
  });

  it("is nothing before the agent review starts and while it is running", async () => {
    const { review, shownOf } = await openStarted(ONLY_CONFTEST);
    expect(review()).toMatchObject({ decision: "reviewing", reviewRunId: expect.any(String) });
    expect(shownOf(review())).toEqual(NOTHING);
    expect(shownOf({ ...review(), reviewRunId: null, reviewedSha: null })).toEqual(NOTHING);
  });

  it("is to confirm it once the review ended without confirming it", async () => {
    const { endReview, review, shownOf } = await openStarted(ONLY_CONFTEST);
    await endReview(reportOf([]));
    expect(shownOf(review())).toEqual({ kind: "setup", toConfirm: [CONFTEST_BOX] });
  });

  it("is to look at once when conftest.py was deleted", async () => {
    const { review, shownOf } = await openStarted([[CONFTEST, "deleted"]], { listed: { checks: "pending" } });
    expect(shownOf(review())).toEqual({ kind: "setup", toConfirm: [suspectTodoOf(`demo: \`${CONFTEST}\` (CI or test config deleted)`)] });
  });
});

describe("the prompt of the agent review", () => {
  const LOOSENED = [/skips tests or stops collecting them[^\n]*collect_ignore/, /replaces product code with a fake[^\n]*monkeypatch/, /swallows errors[^\n]*except/, /removes a check[^\n]*assertion/];
  const CONSEQUENCES = [/Any of these is a blocking finding, in every review round/, /do not list that `conftest\.py` under `## Manual checks done`/, /not sure[^\n]*do not list/];

  it("names every way to loosen conftest.py, as a blocking finding that is not listed as done", async () => {
    const { reviewRuns } = await openStarted(BOTH);
    const prompt = reviewRuns()[0]?.input.prompt ?? "";

    for (const rule of [...LOOSENED, ...CONSEQUENCES]) expect(prompt).toMatch(rule);
    for (const box of [CONFTEST_BOX, CART_BOX]) expect(prompt).toContain(`- ${box}`);
  });

  it("says so in a late round too, with the reason that blocks there", async () => {
    const { endReview, onGitHub, poll, push, reviewRuns } = await openStarted(BOTH);
    for (const _round of [1, 2]) {
      await endReview(reportOf([], "blocking"));
      onGitHub.headSha = push([[CONFTEST, "changed"]]);
      await poll();
    }
    await vi.waitFor(() => expect(reviewRuns()).toHaveLength(3), WAIT);
    const prompt = reviewRuns()[2]?.input.prompt ?? "";

    expect(prompt).toContain("This is review round 3");
    for (const rule of [...LOOSENED, ...CONSEQUENCES]) expect(prompt).toMatch(rule);
    expect(prompt).toContain("Blocks because: tests or CI are broken");
  });

  it("does not hold those rules when no conftest.py changed", async () => {
    const { reviewRuns } = await openStarted([[CART_TEST, "changed"]]);

    expect(reviewRuns()[0]?.input.prompt).toContain(CART_BOX);
    expect(reviewRuns()[0]?.input.prompt).not.toContain("stops collecting them");
  });
});

describe("a pull request the older version reviewed", () => {
  it.each([
    ["did not confirm conftest.py", [CART_BOX]],
    ["confirmed conftest.py without the new rules", [CONFTEST_BOX, CART_BOX]],
  ])("whose review %s is reviewed once more and merged at the same commit", async (_what, manualChecksDone) => {
    const { before, endReview, headSha, merges, poll, review, reviewRuns, start } = await openPullRequest(BOTH, { saved: { manualChecksDone } });
    expect(before).toMatchObject({ decision: "needs-human", headSha, reviewedSha: headSha, manualChecks: [CONFTEST_BOX, CART_BOX] });

    await start();
    await poll();
    expect(merges).toEqual([]);
    expect(review()).toMatchObject({ decision: "reviewing", headSha, manualChecksDone: [] });
    const prompt = await endReview(reportOf([CONFTEST_BOX, CART_BOX]));

    expect(prompt).toContain("stops collecting them");
    expect(merges).toMatchObject([{ headSha }]);
    expect(review().decision).toBe("merged");
    await poll();
    expect(reviewRuns()).toHaveLength(1);
  });

  it("waits for a person when the new review does not confirm it, and is not reviewed again", async () => {
    const { endReview, merges, poll, review, reviewRuns, shownOf, start } = await openPullRequest(BOTH, { saved: { manualChecksDone: [CONFTEST_BOX, CART_BOX] } });
    await start();

    await endReview(reportOf([CART_BOX]));
    for (const _check of [1, 2, 3]) await poll();

    expect(review().decision).toBe("needs-human");
    expect(shownOf(review())).toEqual({ kind: "setup", toConfirm: [CONFTEST_BOX] });
    expect(merges).toEqual([]);
    expect(reviewRuns()).toHaveLength(1);
  });

  it("is not reviewed again when its conftest.py is in .github/: a person looks anyway", async () => {
    const box = suspectTodoOf(`demo: \`${CI_CONFTEST}\` (CI or test config changed)`);
    const { merges, poll, review, reviewRuns, start } = await openPullRequest([[CI_CONFTEST, "changed"]], { saved: { manualChecksDone: [box] } });

    await start();
    await poll();

    expect(review().decision).toBe("needs-human");
    expect(reviewRuns()).toHaveLength(0);
    expect(merges).toEqual([]);
  });

  it("is not merged on the old confirmation while its change cannot be read", async () => {
    const { merges, poll, review, reviewRuns, setGitHubDown, start } = await openPullRequest(BOTH, { saved: { manualChecksDone: [CONFTEST_BOX, CART_BOX] } });
    setGitHubDown(true);
    await start();
    expect(review().decision).toBe("needs-human");
    expect(reviewRuns()).toHaveLength(0);

    setGitHubDown(false);
    await poll();
    await vi.waitFor(() => expect(reviewRuns()).toHaveLength(1), WAIT);
    expect(merges).toEqual([]);
  });

  it("is not reviewed again when an acceptance command runs its conftest.py: a person looks anyway", async () => {
    const { merges, review, reviewRuns, start } = await openPullRequest(BOTH, { task: RUNS_CONFTEST, saved: { manualChecksDone: [CONFTEST_BOX, CART_BOX] } });

    await start();

    expect(review().decision).toBe("needs-human");
    expect(review().reasons.join(" · ")).toContain(RUN_BY_ACCEPTANCE);
    expect(reviewRuns()).toHaveLength(0);
    expect(merges).toEqual([]);
  });

  it("is merged on its old confirmation when only old tests changed", async () => {
    const { merges, reviewRuns, start } = await openPullRequest([[CART_TEST, "changed"]], { saved: { manualChecksDone: [CART_BOX] } });

    await start();

    expect(merges).toHaveLength(1);
    expect(reviewRuns()).toHaveLength(0);
  });
});

describe("the design document", () => {
  it("states the rule of a changed conftest.py in section 5.16", () => {
    const text = readFileSync(resolve(import.meta.dirname, "../../../docs/design/phase-3-finish-or-stop.md"), "utf8");
    const start = text.search(/^#+ 5\.16\b/m);
    const section = text.slice(start, start + 1 + text.slice(start + 1).search(/^#+ (?:5\.17|6)\b/m));

    expect(start).toBeGreaterThan(-1);
    expect(section).toContain("A changed `conftest.py` follows the rule of a changed old test");
    for (const part of ["skips tests or stops collecting them", "replaces product code with a fake", "swallows errors", "removes a check", "deleted, moved to another folder", "an acceptance command runs", "any other config file changed", "a `conftest.py` in `.github/` is a file of the CI", "reviewed once more at the same commit"]) expect(section).toContain(part);
  });
});
