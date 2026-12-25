import { criteriaOf } from "../../packages/shared/src/index.ts";
import { createFixTaskWriter } from "../../packages/daemon/src/fix-task-writer.ts";
import { branchNoteFor } from "../../packages/daemon/src/fix-task-text.ts";
import { findHandoverGaps, isCommandAllowed } from "../../packages/daemon/src/handover-gate.ts";

const RUNS_PER_REPORT = 2;
const PROOF_COMMAND_PATTERN = /Proof:\s*[^`]*`([^`]+)`/i;
const writeFixTask = createFixTaskWriter(process.env.AGENT_FLEET_CLAUDE ?? "claude");

const SAMPLES = [
  {
    name: "three findings in a TypeScript shop",
    context: {
      problem: "review-findings",
      repository: "sample-shop",
      number: 41,
      title: "feat(cart): discount codes",
      branch: "feat/discount-codes",
      baseRef: "main",
      failingChecks: [],
      developerCommands: ["pnpm test", "pnpm typecheck", "pnpm lint", "pnpm exec vitest run"],
      changedFiles: ["src/cart/discount.ts", "src/cart/total.ts", "src/cart/total.test.ts", "src/cart/checkout.tsx"],
      log: [
        "# Review: feat(cart): discount codes",
        "**3 Important · 1 Nit · 0 Pre-existing**",
        "",
        "## Important",
        "### 1. A code can be used twice in the same order",
        "`src/cart/discount.ts:42`",
        "- Failure scenario: applying SAVE10 twice takes 20% off, because the list of used codes is only read, never written.",
        "- Fix: refuse a code already in `order.codes`.",
        "",
        "### 2. The total goes below zero",
        "`src/cart/total.ts:18`",
        "- Failure scenario: a cart of 5.00 with a fixed discount of 8.00 shows -3.00 and the payment page fails.",
        "- Fix: stop at 0.",
        "",
        "### 3. An expired code still works on the last day in other time zones",
        "`src/cart/discount.ts:61`",
        "- Failure scenario: with TZ=Asia/Ho_Chi_Minh, a code that expires 2026-05-01T00:00Z is accepted until 07:00.",
        "- Fix: compare the instants, not the local dates.",
        "",
        "## Nit",
        "### 1. `src/cart/checkout.tsx:12` names a variable `d`",
        "",
        "Summary: Ba lỗi tính giảm giá phải sửa.",
        "Verdict: blocking",
      ].join("\n"),
    },
  },
  {
    name: "one finding in a Python service, narrow commands",
    context: {
      problem: "review-findings",
      repository: "sample-notes",
      number: 7,
      title: "feat(notes): search by tag",
      branch: "feat/search-by-tag",
      baseRef: "dev",
      failingChecks: [],
      developerCommands: ["uv run pytest", "uv run ruff check"],
      changedFiles: ["app/notes/search.py", "app/notes/api.py", "tests/notes/test_search.py"],
      log: [
        "# Review: feat(notes): search by tag",
        "**1 Important · 0 Nit · 0 Pre-existing**",
        "",
        "## Important",
        "### 1. Searching a tag shows notes of other accounts",
        "`app/notes/search.py:88`",
        "- Failure scenario: account A and account B both have a note tagged `work`. A searches `work` and gets both notes, because the tag branch builds a new query without the account filter.",
        "- Fix: filter by `account_id` in the tag branch too.",
        "",
        "```",
        ">>> search(account=1, tag='work')",
        "[Note(id=3, account=1), Note(id=9, account=2)]",
        "```",
        "",
        "Summary: Tìm theo thẻ làm lộ ghi chú của tài khoản khác.",
        "Verdict: blocking",
      ].join("\n"),
    },
  },
  {
    name: "a finding about a test that proves nothing, any command allowed",
    context: {
      problem: "review-findings",
      repository: "sample-desktop",
      number: 128,
      title: "fix(sync): retry a failed upload",
      branch: "fix/retry-upload",
      baseRef: "main",
      failingChecks: [],
      developerCommands: ["*"],
      changedFiles: ["packages/sync/src/upload.ts", "packages/sync/src/queue.ts", "packages/sync/test/upload.test.ts"],
      log: [
        "# Review: fix(sync): retry a failed upload",
        "**2 Important · 0 Nit · 1 Pre-existing**",
        "",
        "## Important",
        "### 1. The retry sends the file again after the server already took it",
        "`packages/sync/src/upload.ts:134`",
        "- Failure scenario: the server stores the file and the answer times out; the retry has a new id, so the file shows twice in the list.",
        "- Fix: send the same upload id on every try.",
        "",
        "### 2. The new test passes without the change",
        "`packages/sync/test/upload.test.ts:51`",
        "- Failure scenario: the fake server never fails, so `retries` is 0 and the test still passes when the retry is removed.",
        "- Fix: make the fake server fail once and assert two tries with one id.",
        "",
        "## Pre-existing",
        "### 1. `packages/sync/src/queue.ts:20` keeps finished uploads forever",
        "",
        "Summary: Thử lại làm file bị gửi hai lần, và test mới không chứng minh gì.",
        "Verdict: blocking",
      ].join("\n"),
    },
  },
];

function judge({ context }, written) {
  if (!written.canFix) return { isComplete: false, detail: `the writer said it cannot be fixed: ${written.blocker}` };
  const description = `${written.description}\n\n${branchNoteFor({ number: context.number, url: `https://example.invalid/pull/${context.number}`, branch: context.branch })}`;
  const criteria = criteriaOf(description);
  const task = { criteria: [], description, goal: null, acceptance: [], parentId: null, integrationBranch: null, fixesPullRequest: { url: "https://example.invalid" } };
  const gaps = findHandoverGaps(task, { landsByPullRequest: true, rescuerActs: true, developerCommands: context.developerCommands });
  const commands = criteria.map((criterion) => PROOF_COMMAND_PATTERN.exec(criterion)?.[1] ?? null);
  const refused = commands.filter((command) => command !== null && !isCommandAllowed(command, context.developerCommands));
  const lines = criteria.map((criterion) => `    - ${criterion}`);
  const notes = [
    gaps.length > 0 ? `    missing: ${gaps.map((gap) => gap.detail).join(" ")}` : "",
    commands.includes(null) ? `    criteria with no command in their Proof: ${commands.filter((command) => command === null).length}` : "",
    refused.length > 0 ? `    commands outside the developer's list: ${refused.join(" | ")}` : "",
  ];
  return { isComplete: gaps.length === 0, detail: [`${criteria.length} criteria`, ...lines, ...notes.filter(Boolean)].join("\n") };
}

async function runOnce(sample, run) {
  try {
    return { sample, run, ...judge(sample, await writeFixTask(sample.context)) };
  } catch (error) {
    return { sample, run, isComplete: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

const runs = SAMPLES.flatMap((sample) => Array.from({ length: RUNS_PER_REPORT }, (_, index) => runOnce(sample, index + 1)));
const outcomes = await Promise.all(runs);
for (const { sample, run, isComplete, detail } of outcomes) console.log(`${isComplete ? "PASS" : "FAIL"} ${sample.name}, run ${run}: ${detail}`);
const complete = outcomes.filter(({ isComplete }) => isComplete).length;
console.log(`${complete}/${outcomes.length} tasks have a Proof for every criterion`);
process.exit(complete === outcomes.length ? 0 : 1);
