import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_ANTI_STUCK, isExistingTestChange, suspectTodoOf, type Project, type PullRequestReview, type Task, type WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrittenFixTask } from "../src/fix-task-writer.ts";
import type { OpenPullRequest, PullRequestSource, SquashMerge } from "../src/pr-reviewer.ts";
import { filesNamedIn } from "../src/handover-gate.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";
import { systemLandingGit } from "../src/task-landing.ts";
import { deleteRunWorktree } from "../src/worktree-cleanup.ts";
import { prepareRunWorktree } from "../src/worktree-prep.ts";
import { createBranch, createRepository, git } from "./fixtures/done-elsewhere.ts";
import { createFleetIn, createStateWithTasks, type FleetOverrides } from "./fixtures/fleet.ts";

const URL = "https://fake.invalid/pr/1";
const FIXED_IN = "https://fake.invalid/pr/2";
const CRITERION = "Khách thấy tổng tiền — Proof: `pnpm test cart`";
const CART_TEST = "test/cart.test.ts";
const PRICE_TEST = "test/price.test.ts";
const WAIT = { timeout: 20_000 };
// Real git and real commands take seconds each on a busy machine. The limit is above WAIT, so a wait that fails names what it waited for.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const FIX: WrittenFixTask = { canFix: true, blocker: null, title: "Repair the cart", description: `Repair it.\n\nDone when:\n- ${CRITERION}`, goal: null };

type DiffKind = "new" | "deleted" | "changed";
const diffOf = (path: string, kind: DiffKind) => `diff --git a/${path} b/${path}\n${kind === "changed" ? "" : `${kind} file mode 100644\n`}index 111..222\n`;
type Change = readonly [path: string, kind: DiffKind];
const linesOf = (changes: readonly Change[], measuring: string[] = []) => suspectChangesOf(changes.map(([path, kind]) => diffOf(path, kind)).join(""), "demo", measuring);
const TWO_CHANGES: Change[] = [[CART_TEST, "changed"], [PRICE_TEST, "changed"]];
const TWO_TESTS = linesOf(TWO_CHANGES);

const provenTask = (changes: Partial<Task>): Partial<Task> => ({
  id: "shop-task",
  title: "Thêm giỏ hàng",
  stage: "done",
  isChecked: true,
  criteria: [CRITERION],
  reviewVerdict: "clear",
  proofChecks: [{ criterion: CRITERION, strength: "rerun", command: "pnpm test cart", detail: "" }],
  landings: [{ projectId: "p1", branch: "cart", prUrl: URL, autoMerge: false, state: "open", note: null }],
  ...changes,
});
const bodyWith = (boxes: readonly string[]) => `Thêm giỏ hàng.\n\n## Cần người làm\n\n${boxes.map((box) => `- [ ] ${box}`).join("\n")}\n`;
const reportOf = (confirmed: readonly string[], verdict = "clear") => `# Review\n\n## Important\nNone\n\n## Manual checks done\n${confirmed.map((check) => `- ${check}\n  Chỉ thêm một ca; mọi ca cũ còn nguyên.`).join("\n")}\n\nSummary: Ổn.\nVerdict: ${verdict}\n`;

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-reviewed-tests-"));
});
// Waits without blocking: a git process this one started may still hold the folder.
afterEach(() => vi.waitFor(() => rmSync(work, { recursive: true, force: true }), WAIT));

async function openFleet({ task = {}, listed = {}, repoPath, landingGit = {}, overrides = {}, projects = [] }: { projects?: Project[]; task?: Partial<Task>; listed?: Partial<OpenPullRequest>; repoPath?: string; landingGit?: FleetOverrides["landingGit"]; overrides?: FleetOverrides }) {
  const seeded = await createStateWithTasks(join(work, "tasks"), [provenTask(task)]);
  const state = { ...seeded, projects: [...seeded.projects.map((project) => ({ ...project, repoPath: repoPath ?? project.repoPath })), ...projects], repositorySettings: seeded.repositorySettings.map((settings) => ({ ...settings, landing: "pr-auto-merge" as const, antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false } })) };
  const onGitHub: OpenPullRequest = { number: 1, title: "Thêm giỏ hàng", url: URL, body: "", headRef: "cart", headSha: "sha-a", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "passing", failingChecks: [], files: [CART_TEST], ...listed };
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
  const fleet = await createFleetIn(join(work, "tasks"), { store: { load: async () => state, save: async () => undefined }, pullRequests: { source, intervalMinutes: 0, dataDir: work }, landingGit, writeFixTask: async () => FIX, rescueTask: async () => Promise.reject(new Error("No rescue is expected")), maxConcurrentRuns: 4, ...overrides });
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
  await orchestrator.saveWorkerSettings(WORKER);
  await poll();
  return { ...fleet, onGitHub, merges, review, poll, endReview };
}

const OLD_FILES = [CART_TEST, PRICE_TEST, `packages/web/${CART_TEST}`, ".github/workflows/ci.yml", "vitest.config.ts", "scripts/check.mjs", "test/jest-e2e.json", "e2e/playwright.ci.config.ts", "test/__snapshots__/cart.test.ts.snap", "test/fixtures/cart.json"];
let commitCount = 0;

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

// The pull request is a real branch, because the worker reads what it holds at its head commit.
// `recorded` is what the task that opened it saved, when that is not what the branch holds.
async function openWithTests(changes: readonly Change[], { task = {}, listed = {}, recorded = linesOf(changes), landingGit = {}, projects = [] }: { projects?: Project[]; task?: Partial<Task>; listed?: Partial<OpenPullRequest>; recorded?: readonly string[]; landingGit?: FleetOverrides["landingGit"] } = {}) {
  const shop = createRepository(work, "shop");
  for (const path of OLD_FILES) writeIn(shop, path, `old ${path}\n`);
  commitAll(shop, "main");
  git(shop, "checkout", "-q", "-b", "cart");
  const headSha = pushChanges(shop, changes);
  const fleet = await openFleet({ repoPath: shop, projects, task: { suspectChanges: [...recorded], ...task }, listed: { headSha, body: bodyWith(recorded.map(suspectTodoOf)), ...listed }, landingGit: { fetchTarget: systemLandingGit.fetchTarget, ...landingGit } });
  return { ...fleet, shop, headSha, push: (later: readonly Change[]) => pushChanges(shop, later) };
}

describe("a pull request that changed only existing tests", () => {
  it("is merged once the review of its head commit confirmed every file", async () => {
    const { endReview, headSha, merges, review } = await openWithTests(TWO_CHANGES);
    expect(merges).toEqual([]);

    await endReview(reportOf(TWO_TESTS.map(suspectTodoOf)));

    expect(merges).toMatchObject([{ url: URL, headSha }]);
    expect(review().decision).toBe("merged");
  });

  it("is merged too when its acceptance command runs the whole suite", async () => {
    const { endReview, merges } = await openWithTests(TWO_CHANGES, { task: { acceptance: ["pnpm test", "pnpm exec vitest run"] } });

    await endReview(reportOf(TWO_TESTS.map(suspectTodoOf)));

    expect(merges).toHaveLength(1);
  });

  it("waits for a person while one file is not confirmed", async () => {
    const { endReview, merges, review } = await openWithTests(TWO_CHANGES);

    await endReview(reportOf([suspectTodoOf(TWO_TESTS[0] ?? "")]));

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining(PRICE_TEST), expect.anything()] });
    expect(merges).toEqual([]);
  });

  it("still waits when the box of an unconfirmed file is missing from the pull request", async () => {
    const { endReview, merges, review } = await openWithTests(TWO_CHANGES, { listed: { body: bodyWith([suspectTodoOf(TWO_TESTS[0] ?? "")]) } });

    const prompt = await endReview(reportOf([suspectTodoOf(TWO_TESTS[0] ?? "")]));

    expect(prompt).toContain(`- ${suspectTodoOf(TWO_TESTS[1] ?? "")}`);
    expect(review().decision).toBe("needs-human");
    expect(merges).toEqual([]);
  });

  it("does not use a confirmation of an older commit", async () => {
    const { endReview, merges, onGitHub, poll, push, review } = await openWithTests(TWO_CHANGES);
    onGitHub.checks = "pending";
    await endReview(reportOf(TWO_TESTS.map(suspectTodoOf)));
    expect(review()).toMatchObject({ decision: "waiting", manualChecksDone: TWO_TESTS.map(suspectTodoOf) });

    const headSha = push([[CART_TEST, "changed"]]);
    Object.assign(onGitHub, { headSha, checks: "passing" });
    await poll();
    expect(review()).toMatchObject({ decision: "reviewing", manualChecksDone: [] });
    await endReview(reportOf([]));

    expect(review()).toMatchObject({ decision: "needs-human", headSha, reviewedSha: headSha });
    expect(merges).toEqual([]);
  });

  it("is not merged while the review blocks it, whatever the review confirmed", async () => {
    const { endReview, merges, review } = await openWithTests(TWO_CHANGES);

    await endReview(reportOf(TWO_TESTS.map(suspectTodoOf), "blocking"));

    expect(review().decision).toBe("blocked");
    expect(merges).toEqual([]);
  });
});

const MANUAL = "Trang giỏ hàng nhìn đúng (kiểm tay)";
const PERSON_ONLY: Array<[what: string, change: Change, measured: string[], task: Partial<Task>, reason: string]> = [
  ["a test file was deleted", [CART_TEST, "deleted"], [], {}, "xoá 1 file test cũ"],
  ["a CI config changed", [".github/workflows/ci.yml", "changed"], [], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["a test config changed", ["vitest.config.ts", "changed"], [], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["the test config of an end-to-end suite changed", ["test/jest-e2e.json", "changed"], [], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["a test config with a longer name changed", ["e2e/playwright.ci.config.ts", "changed"], [], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["a snapshot changed", ["test/__snapshots__/cart.test.ts.snap", "changed"], [], {}, "sửa 1 file hỗ trợ test"],
  ["the sample data of a test changed", ["test/fixtures/cart.json", "changed"], [], {}, "sửa 1 file hỗ trợ test"],
  ["a script an acceptance command runs changed", ["scripts/check.mjs", "changed"], ["scripts/check.mjs"], { acceptance: ["node scripts/check.mjs"] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["a test an acceptance command runs changed", [CART_TEST, "changed"], [CART_TEST], { acceptance: [`pnpm exec vitest run ${CART_TEST}`] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["a test of a package its acceptance command enters changed", [`packages/web/${CART_TEST}`, "changed"], [CART_TEST], { acceptance: [`pnpm --filter web exec vitest run ${CART_TEST}`] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["a measured test was saved with the old label", [CART_TEST, "changed"], [], { acceptance: [`pnpm exec vitest run ${CART_TEST}`] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["a test an acceptance command picks by name changed", [CART_TEST, "changed"], [], { acceptance: ["pnpm nx test web --run cart"] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["a fake was added outside the tests", ["src/fake-cart.ts", "new"], [], {}, "thêm 1 file giả lập ngoài phần test"],
  ["a criterion is checked by hand", [CART_TEST, "changed"], [], { criteria: [CRITERION, MANUAL] }, "1 tiêu chí cần bạn kiểm tay"],
];

describe("a pull request that still needs a person", () => {
  it.each(PERSON_ONLY)("when %s, even if the review lists every line as done", async (_what, change, measured, task, reason) => {
    const lines = linesOf([change], measured);
    const { endReview, headSha, merges, review } = await openWithTests([change], { task, recorded: lines });

    await endReview(reportOf(lines.map(suspectTodoOf)));

    expect(review()).toMatchObject({ decision: "needs-human", reviewVerdict: "clear", reviewedSha: headSha });
    expect(review().reasons.join(" · ")).toContain(reason);
    expect(merges).toEqual([]);
  });

  it("when an old test is confirmed but another kind of change is not something an agent may confirm", async () => {
    const changes: Change[] = [[CART_TEST, "changed"], [PRICE_TEST, "deleted"]];
    const { endReview, merges, review } = await openWithTests(changes);

    await endReview(reportOf(linesOf(changes).map(suspectTodoOf)));

    expect(review().decision).toBe("needs-human");
    expect(merges).toEqual([]);
  });
});

// Every way to pick one test file: what a runner accepts, not only a full path.
const SELECTS_CART = [
  "pnpm exec vitest run cart",
  "pnpm exec vitest run test/cart",
  "pnpm exec vitest run test/cart.test",
  `pnpm exec vitest run ${CART_TEST}:12`,
  "pnpm exec vitest --config vitest.unit.ts run --coverage CART",
  "pnpm nx test web --testPathPatterns=cart",
  "pnpm nx test web --run cart",
  "npm test -- cart",
  "CI=1 pnpm --filter web test cart",
  "npx jest 'price|cart'",
  "npx jest \"cart\\.test\\.ts$\"",
  "node --test \"test/**/cart*.test.ts\"",
  "pnpm exec vitest run \"test/{cart,price}.test.ts\"",
  "pnpm exec vitest run test\\cart",
  "pnpm test:cart",
  "yarn workspace web test cart",
  "timeout 60 pnpm turbo run test -- cart",
  `bash -c "cd packages/web && pnpm exec vitest run cart"`,
  "pytest test/cart.test.ts::test_total",
];
// The whole suite, or a whole folder of it, picks no file: if it did, no changed test could ever merge without a person.
const SELECTS_NO_FILE = ["pnpm test", "pnpm exec vitest run", "node --test", "node --test \"test/**/*.test.ts\"", "pnpm exec vitest run test", "pnpm exec vitest run ./test/", "pnpm --filter cart test", "pnpm nx test cart", "cd cart && pnpm test", "pnpm exec vitest run --exclude cart", "pnpm exec vitest run price", "pnpm exec vitest run --retry 2", "pnpm test:unit", "node scripts/run.mjs cart", `node -e "check(cart)"`, "pnpm daemon:cart", "pnpm lint cart", `bash -c "pnpm test"`];

describe("the old test an acceptance command runs", () => {
  const labelOf = (path: string, command: string) => linesOf([[path, "changed"]], filesNamedIn(command))[0];

  it.each(SELECTS_CART)("is the one picked by `%s`", (command) => expect(labelOf(CART_TEST, command)).toContain("run by the task's acceptance command"));

  it.each(SELECTS_NO_FILE)("is no file in particular for `%s`", (command) => expect(labelOf(CART_TEST, command)).toBe(`demo: \`${CART_TEST}\` (existing test changed)`));

  it.each(["run", "watch", "build", "unit", "2026-12-23"])("is found when the test itself is called %s", (name) => expect(labelOf(`test/${name}.test.ts`, `pnpm exec vitest run ${name}`)).toContain("acceptance command"));

  it("is not found in the words that start the runner", () => expect(labelOf("test/runner.test.ts", "pnpm exec vitest run cart")).toContain("(existing test changed)"));

  it("does not make the product file of the same name a measured file", () => expect(linesOf([["src/cart.ts", "changed"]], filesNamedIn("pnpm exec vitest run cart"))).toEqual([]));

  it("counts as deleted when it is renamed so that the command no longer runs it", () => {
    const diff = `diff --git a/${CART_TEST} b/test/basket.test.ts\nsimilarity index 90%\nrename from ${CART_TEST}\nrename to test/basket.test.ts\n`;
    expect(suspectChangesOf(diff, "demo", filesNamedIn("pnpm exec vitest run cart"))).toEqual([`demo: \`${CART_TEST}\` (run by the task's acceptance command, and deleted by the developer)`]);
  });
});

// Only a file that is certainly a test may be confirmed by the agent; whatever is not known waits for a person.
const LABELS: Array<[path: string, kind: DiffKind, label: string, agentMayConfirm: boolean]> = [
  ["test/cart.test.mjs", "changed", "existing test changed", true],
  ["src/cart.spec.tsx", "changed", "existing test changed", true],
  ["test/app.e2e-spec.ts", "changed", "existing test changed", true],
  ["cypress/e2e/cart.cy.ts", "changed", "existing test changed", true],
  ["tests/test_cart.py", "changed", "existing test changed", true],
  ["src/test_cart.py", "changed", "existing test changed", true],
  ["pkg/cart_test.go", "changed", "existing test changed", true],
  ["spec/cart_spec.rb", "changed", "existing test changed", true],
  ["src/test_cart.py", "deleted", "existing test deleted", false],
  ["pkg/cart_test.go", "deleted", "existing test deleted", false],
  ["test/setup.ts", "deleted", "existing test deleted", false],
  ["test/jest-e2e.json", "changed", "CI or test config changed", false],
  ["e2e/playwright.ci.config.ts", "changed", "CI or test config changed", false],
  ["vitest.workspace.ts", "changed", "CI or test config changed", false],
  [".mocharc.cjs", "changed", "CI or test config changed", false],
  [".github/actions/test/action.yml", "changed", "CI or test config changed", false],
  ["test/setup.ts", "changed", "test support file changed", false],
  ["test/fixtures/cart.json", "changed", "test support file changed", false],
  ["test/fixtures/sample.test.ts", "changed", "test support file changed", false],
  ["test/a.snap", "changed", "test support file changed", false],
  ["test/anything.xyz", "changed", "test support file changed", false],
];
const MOVED: Array<[from: string, to: string, label: string, agentMayConfirm: boolean]> = [
  ["test/cart.test.mjs", "test/basket.test.mjs", "existing test changed", true],
  ["tests/test_cart.py", "tests/test_basket.py", "existing test changed", true],
  ["test/cart.test.mjs", "test/cart.test.mjs.bak", "existing test deleted", false],
  ["test/cart.test.mjs", "test/cart.mjs", "existing test deleted", false],
  ["test/cart.test.mjs", "test/old/cart.test.mjs", "existing test deleted", false],
  ["test/cart.test.ts", "test/cart.cy.ts", "existing test deleted", false],
  ["tests/test_cart.py", "tests/cart.py", "existing test deleted", false],
  ["test/helpers.ts", "test/helpers.test.ts", "existing test deleted", false],
  ["test/jest-e2e.json", "test/e2e.json", "CI or test config deleted", false],
];

describe("what an agent may confirm", () => {
  const renameOf = (from: string, to: string) => `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

  it.each(LABELS)("%s %s is labelled \"%s\" (an agent may confirm it: %s)", (path, kind, label, agentMayConfirm) => {
    const lines = linesOf([[path, kind]]);
    expect(lines).toEqual([`demo: \`${path}\` (${label})`]);
    expect(lines.every(isExistingTestChange)).toBe(agentMayConfirm);
  });

  it.each(MOVED)("%s renamed to %s is labelled \"%s\" (an agent may confirm it: %s)", (from, to, label, agentMayConfirm) => {
    const lines = suspectChangesOf(renameOf(from, to), "demo");
    expect(lines).toEqual([`demo: \`${agentMayConfirm ? to : from}\` (${label})`]);
    expect(lines.every(isExistingTestChange)).toBe(agentMayConfirm);
  });

  it.each(["test/a.snap", "test/jest-e2e.json", "test/cart.test.mjs.bak"])("never is %s, also when it was saved with the old label", (path) => {
    expect(isExistingTestChange(`shop: \`${path}\` (existing test changed)`)).toBe(false);
    expect(isExistingTestChange(suspectTodoOf(`shop: \`${path}\` (existing test changed)`))).toBe(false);
  });
});

const CART_CHANGE: Change = [CART_TEST, "changed"];
const CART_LINE = suspectTodoOf(linesOf([CART_CHANGE])[0] ?? "");
const PRICE_LINE = suspectTodoOf(linesOf([[PRICE_TEST, "changed"]])[0] ?? "");
const PUSHED_LATER: Array<[what: string, change: Change, task: Partial<Task>, reason: string]> = [
  ["deleted another old test", [PRICE_TEST, "deleted"], {}, "xoá 1 file test cũ"],
  ["deleted the test the task had changed", [CART_TEST, "deleted"], {}, "xoá 1 file test cũ"],
  ["changed the CI config", [".github/workflows/ci.yml", "changed"], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["changed the test config", ["vitest.config.ts", "changed"], {}, "sửa 1 file cấu hình CI hoặc test"],
  ["changed a file an acceptance command runs", ["scripts/check.mjs", "changed"], { acceptance: ["node scripts/check.mjs"] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["changed a test an acceptance command picks by name", [PRICE_TEST, "changed"], { acceptance: ["pnpm exec vitest run price"] }, "sửa 1 file do lệnh nghiệm thu chạy"],
  ["added a fake outside the tests", ["src/fake-cart.ts", "new"], {}, "thêm 1 file giả lập ngoài phần test"],
];

// A fix task lands on the branch of the pull request, so the task that opened it knows nothing of this.
describe("a pull request that got more changes after its task ended", () => {
  it.each(PUSHED_LATER)("waits for a person when a later commit %s, although every box is confirmed", async (_what, later, task, reason) => {
    const { endReview, merges, onGitHub, poll, push, review } = await openWithTests([CART_CHANGE], { task, listed: { checks: "failing" } });
    Object.assign(onGitHub, { headSha: push([later]), checks: "passing" });
    await poll();

    await endReview(reportOf([CART_LINE]));

    expect(review()).toMatchObject({ decision: "needs-human", reviewVerdict: "clear", manualChecksDone: [CART_LINE] });
    expect(review().reasons.join(" · ")).toContain(reason);
    expect(merges).toEqual([]);
  });

  it("waits for a person when a later commit moved an old test to where no runner finds it", async () => {
    const { endReview, merges, onGitHub, poll, review, shop } = await openWithTests([CART_CHANGE]);
    mkdirSync(join(shop, "old"));
    git(shop, "mv", PRICE_TEST, "old/price.txt");
    onGitHub.headSha = commitAll(shop, "cart");
    await endReview(reportOf([]));
    await poll();

    await endReview(reportOf([CART_LINE]));

    expect(review().reasons.join(" · ")).toContain("xoá 1 file test cũ");
    expect(merges).toEqual([]);
  });

  it.each([`${CART_TEST}.bak`, "test/cart.ts"])("waits for a person when an old test was renamed to %s in the same folder", async (to) => {
    const { endReview, merges, onGitHub, poll, review, shop } = await openWithTests([[PRICE_TEST, "changed"]]);
    git(shop, "mv", CART_TEST, to);
    onGitHub.headSha = commitAll(shop, "cart");
    await endReview(reportOf([]));
    await poll();

    await endReview(reportOf([PRICE_LINE, suspectTodoOf(`demo: \`${CART_TEST}\` (existing test deleted)`)]));

    expect(review()).toMatchObject({ decision: "needs-human" });
    expect(review().reasons.join(" · ")).toContain("xoá 1 file test cũ");
    expect(merges).toEqual([]);
  });

  it("waits for a person when the task itself changed nothing suspicious", async () => {
    const { endReview, merges, review } = await openWithTests([[PRICE_TEST, "deleted"]], { recorded: [] });

    await endReview(reportOf([]));

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("xoá 1 file test cũ"), expect.anything()] });
    expect(merges).toEqual([]);
  });

  it("asks the review about an old test that has no box, and merges once that is confirmed too", async () => {
    const { endReview, headSha, merges } = await openWithTests([CART_CHANGE, [PRICE_TEST, "changed"]], { recorded: linesOf([CART_CHANGE]) });

    const prompt = await endReview(reportOf([CART_LINE, PRICE_LINE]));

    expect(prompt).toContain(`- ${PRICE_LINE}`);
    expect(merges).toMatchObject([{ headSha }]);
  });

  it("waits for a person when that old test is not confirmed", async () => {
    const { endReview, merges, review } = await openWithTests([CART_CHANGE, [PRICE_TEST, "changed"]], { recorded: linesOf([CART_CHANGE]) });

    await endReview(reportOf([CART_LINE]));

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("sửa 2 file test cũ"), expect.anything()] });
    expect(merges).toEqual([]);
  });

  it("is not merged while its change cannot be read, and is once it can", async () => {
    let isGitHubDown = true;
    const fetchTarget: typeof systemLandingGit.fetchTarget = async (...given) => (isGitHubDown ? Promise.reject(new Error("no connection")) : systemLandingGit.fetchTarget(...given));
    const { endReview, merges, poll, review } = await openWithTests([CART_CHANGE], { landingGit: { fetchTarget } });

    await endReview(reportOf([CART_LINE]));
    expect(review().reasons.join(" · ")).toContain("chưa đọc được pull request này thay đổi những file nào");
    expect(merges).toEqual([]);

    isGitHubDown = false;
    await poll();
    expect(merges).toHaveLength(1);
  });
});

// One task, two repositories: each pull request answers for the files of its own repository.
describe("a pull request of a task that also changed another repository", () => {
  const OTHER_LINE = `api: \`${PRICE_TEST}\` (existing test changed)`;
  const landingIn = (projectId: string, prUrl: string | null): Task["landings"][number] => ({ projectId, branch: "cart", prUrl, autoMerge: false, state: "open", note: null });
  const openWithOther = (otherUrl: string | null) =>
    openWithTests([CART_CHANGE], {
      recorded: linesOf([CART_CHANGE]),
      task: { suspectChanges: [...linesOf([CART_CHANGE]), OTHER_LINE], landings: [landingIn("p1", URL), landingIn("p2", otherUrl)] },
      projects: [{ id: "p2", name: "api", repoPath: "C:/repos/api" }],
    });

  it("is merged when its own old test is confirmed, and never asks about the file it does not hold", async () => {
    const { endReview, merges } = await openWithOther("https://fake.invalid/pr/7");

    const prompt = await endReview(reportOf([CART_LINE]));

    expect(prompt).toContain(CART_LINE);
    expect(prompt).not.toContain(OTHER_LINE);
    expect(merges).toHaveLength(1);
  });

  it("waits for a person when no pull request holds the change of the other repository", async () => {
    const { endReview, merges, review } = await openWithOther(null);

    await endReview(reportOf([CART_LINE]));

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("sửa 2 file test cũ"), expect.anything()] });
    expect(merges).toEqual([]);
  });
});

describe("a pull request in a repository without CI", () => {
  it("waits for a person although the review confirmed its old test, because nothing ran the tests again", async () => {
    const { endReview, merges, review } = await openWithTests([CART_CHANGE], { listed: { checks: "none" } });

    await endReview(reportOf([CART_LINE]));

    expect(review()).toMatchObject({ decision: "needs-human", manualChecksDone: [CART_LINE], reasons: [expect.stringContaining("không có CI nào chạy lại test"), expect.anything()] });
    expect(merges).toEqual([]);
  });

  it("is merged as before when it changed nothing suspicious", async () => {
    const { endReview, merges } = await openWithTests([["src/cart.ts", "new"]], { listed: { checks: "none" } });

    await endReview(reportOf([]));

    expect(merges).toHaveLength(1);
  });
});

describe("the prompt of the agent review", () => {
  const RULES = [/compare the old and the new version of that file/, /removed, loosened or skipped[^\n]*it is a blocking finding, in every review round/, /do not list that file as done/];

  it("says a loosened test is a blocking finding and must not be listed as done", async () => {
    const { started } = await openWithTests(TWO_CHANGES);
    const prompt = started[0]?.input.prompt ?? "";

    for (const rule of RULES) expect(prompt).toMatch(rule);
    for (const line of TWO_TESTS) expect(prompt).toContain(`- ${suspectTodoOf(line)}`);
  });

  it("says so in a late round too, with the reason that blocks there", async () => {
    const { endReview, onGitHub, poll, push, started, review } = await openWithTests(TWO_CHANGES);
    for (const _round of [1, 2]) {
      await endReview(reportOf([], "blocking"));
      onGitHub.headSha = push([[CART_TEST, "changed"]]);
      await poll();
    }
    await vi.waitFor(() => expect(review()).toMatchObject({ headSha: onGitHub.headSha, reviewRunId: expect.any(String) }), WAIT);
    const prompt = started.map(({ input }) => input.prompt).findLast((text) => text.includes("You review GitHub pull request")) ?? "";

    expect(prompt).toContain("This is review round 3");
    for (const rule of RULES) expect(prompt).toMatch(rule);
    expect(prompt).toContain("Blocks because: tests or CI are broken");
  });

  it("does not hold those rules when no old test changed", async () => {
    const { started } = await openFleet({ listed: { body: bodyWith(["Mở trang giỏ hàng và xem tổng tiền"]) } });

    expect(started[0]?.input.prompt).toContain("Mở trang giỏ hàng và xem tổng tiền");
    expect(started[0]?.input.prompt).not.toMatch(/existing test file/);
  });
});

describe("a pull request whose CI fails", () => {
  async function openFailing() {
    const shop = createRepository(work, "shop");
    const headSha = createBranch(shop, "cart");
    git(shop, "checkout", "-q", "main");
    const pushBranch = vi.fn(systemLandingGit.pushBranch);
    const known: { mergeCommit: string | null } = { mergeCommit: null };
    const fleet = await openFleet({
      repoPath: shop,
      listed: { headSha, checks: "failing", failingChecks: ["test"] },
      landingGit: { ...systemLandingGit, pushBranch, mergeCommitOf: async () => known.mergeCommit, pullRequestState: async (_repoPath, url) => (url === URL ? "OPEN" : "MERGED"), pullRequestBase: async () => "main", pullRequestFacts: async () => ({ setupTodos: [], isDraft: false, mergeable: "UNKNOWN", checks: "failing", failingChecks: ["test"] }) },
      overrides: { prepareWorktree: prepareRunWorktree, deleteWorktree: deleteRunWorktree },
    });
    const fixTask = () => fleet.orchestrator.listTasks().find((task) => task.fixesPullRequest?.url === URL);
    await vi.waitFor(() => expect(fixTask()?.stage).toBe("developing"), WAIT);
    await vi.waitFor(() => expect(fleet.started.length).toBeGreaterThan(0), WAIT);
    const taskId = fixTask()?.id ?? "";
    await fleet.orchestrator.stopTasks([taskId]);
    await vi.waitFor(() => expect(fleet.review().decision).toBe("needs-human"), WAIT);
    const fixOnMain = () => {
      writeFileSync(join(shop, "fix.txt"), "fixed\n");
      git(shop, "add", "-A");
      git(shop, "commit", "-q", "-m", "fix the test");
      git(shop, "push", "-q", "origin", "main");
      return git(shop, "rev-parse", "HEAD");
    };
    const closeAsFixedElsewhere = (mergeCommit: string) => {
      known.mergeCommit = mergeCommit;
      return fleet.orchestrator.closeTaskDoneElsewhere({ taskId, pullRequest: FIXED_IN, closedBy: "app-user" });
    };
    const remoteHead = () => git(shop, "ls-remote", "origin", "refs/heads/cart").split(/\s+/)[0] ?? "";
    return { ...fleet, shop, headSha, pushBranch, fixOnMain, closeAsFixedElsewhere, remoteHead };
  }

  it("still needs a person when a person stopped its fix task", async () => {
    const { poll, pushBranch, review } = await openFailing();

    await poll();

    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("Không agent nào đang sửa"), "CI failing: test"] });
    expect(pushBranch).not.toHaveBeenCalled();
  });

  it("gets the base once when the fix is there, and needs a person when CI still fails after it", async () => {
    const { closeAsFixedElsewhere, fixOnMain, headSha, onGitHub, poll, pushBranch, remoteHead, review, shop } = await openFailing();
    const fix = fixOnMain();

    await closeAsFixedElsewhere(fix);
    await vi.waitFor(() => expect(review()).toMatchObject({ decision: "blocked", pendingFix: "update-base" }), WAIT);
    await poll();

    const pushed = remoteHead();
    expect(pushed).not.toBe(headSha);
    git(shop, "fetch", "-q", "origin");
    expect(git(shop, "merge-base", fix, pushed)).toBe(fix);
    expect(review()).toMatchObject({ decision: "waiting", headSha: pushed, checks: "pending", baseUpdate: { outcome: "pushed", previousHead: headSha, head: pushed } });

    await poll();
    expect(review()).toMatchObject({ decision: "waiting", headSha: pushed });
    Object.assign(onGitHub, { headSha: pushed, checks: "none", failingChecks: [] });
    await poll();
    expect(review()).toMatchObject({ decision: "waiting", reasons: ["CI is still running"] });

    Object.assign(onGitHub, { checks: "failing", failingChecks: ["test"] });
    await poll();
    await poll();
    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("đã đưa main vào nhánh này một lần mà vẫn chưa đạt"), "CI failing: test"] });
    expect(pushBranch).toHaveBeenCalledTimes(1);
  });

  it("waits for a person while the fix is not on the base, and brings it in once it is", async () => {
    const { closeAsFixedElsewhere, poll, pushBranch, review, shop } = await openFailing();
    const fix = createBranch(shop, "elsewhere");
    await closeAsFixedElsewhere(fix);
    await poll();
    expect(review()).toMatchObject({ decision: "needs-human", reasons: [expect.stringContaining("Bản sửa đó chưa có trên main"), "CI failing: test"] });
    expect(pushBranch).not.toHaveBeenCalled();

    git(shop, "push", "-q", "origin", `${fix}:refs/heads/main`);
    await poll();

    expect(review().decision).toBe("waiting");
    expect(pushBranch).toHaveBeenCalledTimes(1);
  });
});

describe("the design document", () => {
  it("states the merge rule and its limits in section 5.16", () => {
    const text = readFileSync(resolve(import.meta.dirname, "../../../docs/design/phase-3-finish-or-stop.md"), "utf8");
    const start = text.search(/^#+ 5\.16\b/m);
    const section = text.slice(start, start + 1 + text.slice(start + 1).search(/^#+ (?:5\.17|6)\b/m));

    expect(start).toBeGreaterThan(-1);
    expect(section).toContain("merges a pull request whose only suspicious changes are existing tests changed, once the agent review of its current head commit confirmed every one of them, found nothing blocking, and CI is green");
    for (const limit of ["A confirmation belongs to one commit", "a test file was deleted", "a CI or test config file changed", "any other file of a test folder changed", "a file an acceptance command runs changed", "a mock, fake or stub was added outside the tests", "a criterion is checked by hand", "is a blocking finding, never a confirmed one"]) expect(section).toContain(limit);
  });
});
