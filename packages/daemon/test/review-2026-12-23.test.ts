import { DEFAULT_WATCHDOG, type LedgerRound, type RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import type { CheckResult } from "../src/check-compare.ts";
import { parseCommand } from "../src/command-parts.ts";
import { criterionKey, isCommandAllowed, probeOutcomeOf } from "../src/handover-gate.ts";
import { bestRoundOf, checkName, regressedChecks } from "../src/progress.ts";
import { isCheckCall, RunWatchdog } from "../src/run-watchdog.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";

// Regressions found in the review of 2026-12-23, one block per bug.

const MINUTE = 60_000;
const limits = { ...DEFAULT_WATCHDOG, wallMinutes: null };
let id = 0;

function run(watchdog: RunWatchdog, toolName: string, input: Record<string, string>, isError: boolean, summary: string, at: number) {
  const toolUseId = `u${++id}`;
  const events: RunEvent[] = [
    { kind: "tool-call", toolUseId, toolName, inputSummary: JSON.stringify(input) },
    { kind: "tool-result", toolUseId, isError, summary },
  ];
  return events.map((event) => watchdog.observe(event, at)).at(-1) ?? null;
}

// A developer whose files change every minute, from one minute to another; the first trip, if any.
function work(watchdog: RunWatchdog, from: number, to: number) {
  for (let minute = from; minute <= to; minute += 1) {
    const trip = watchdog.observeWorktree(`state-${minute}`, minute * MINUTE) ?? watchdog.tick(minute * MINUTE, false);
    if (trip) return trip;
  }
  return null;
}

describe("the watchdog does not end a developer that is doing well", () => {
  it("lets a fast edit-and-test loop go on while fewer tests fail, all within one guard minute", () => {
    const watchdog = new RunWatchdog(limits, 0);
    for (let turn = 0; turn < 8; turn += 1) {
      run(watchdog, "Edit", { file_path: "/w/a.ts" }, false, "ok", turn * 5000);
      expect(run(watchdog, "Bash", { command: "pnpm test" }, true, `Tests: ${9 - turn} failed, ${turn} passed`, turn * 5000 + 2000)).toBeNull();
    }
  });

  it("does not take a search that finds nothing for a failing check", () => {
    const watchdog = new RunWatchdog(limits, 0);
    run(watchdog, "Bash", { command: "grep -rn test src" }, true, "Exit code 1", 0);
    run(watchdog, "Read", { file_path: "/w/log.md" }, false, "12 failed last week", 0);
    expect(work(watchdog, 1, 80)).toBeNull();
  });

  it("stops the clock once every check passes again: the developer went on to new code", () => {
    const watchdog = new RunWatchdog(limits, 0);
    run(watchdog, "Bash", { command: "pnpm test cart" }, true, "Tests: 1 failed", 1000);
    run(watchdog, "Bash", { command: "pnpm test" }, false, "Tests: 5 passed", 2 * MINUTE);
    expect(work(watchdog, 3, 80)).toBeNull();
  });

  it("follows each check on its own: 0 failed in one file does not hide the suite getting better", () => {
    const watchdog = new RunWatchdog(limits, 0);
    run(watchdog, "Bash", { command: "vitest run a" }, false, "Tests: 0 failed, 3 passed", 0);
    run(watchdog, "Bash", { command: "vitest run" }, true, "Tests: 20 failed", 1000);
    expect(work(watchdog, 1, 30)).toBeNull();
    run(watchdog, "Bash", { command: "vitest run" }, true, "Tests: 12 failed", 30 * MINUTE);
    expect(work(watchdog, 31, 70)).toBeNull();
    expect(work(watchdog, 71, 80)?.kind).toBe("no-result");
  });

  it("does not count time the machine slept", () => {
    const watchdog = new RunWatchdog({ ...limits, wallMinutes: 60 }, 0);
    watchdog.observeWorktree("a", 0);
    expect(watchdog.tick(MINUTE, false)).toBeNull();
    watchdog.skip(119 * MINUTE);
    expect(watchdog.tick(121 * MINUTE, false)).toBeNull();
  });

  it("still knows a check when it sees one", () => {
    expect(["pnpm test 2>&1 | tail -5", "cd app && npx tsc --noEmit", "CI=1 pnpm lint", "go test ./..."].every((command) => isCheckCall(command))).toBe(true);
    expect(["cat package.json | grep test", "ls tests", "git diff tests/a.ts", "node server.mjs"].some((command) => isCheckCall(command))).toBe(false);
    expect(isCheckCall("node gate.mjs", ["node gate.mjs"])).toBe(true);
  });
});

describe("checks belong to a repository, and going back never picks a broken round", () => {
  const round = (fields: Partial<LedgerRound> & { round: number }): LedgerRound => ({ at: "", diffHash: { app: `${fields.round}` }, files: {}, failures: [], passing: [], met: ["c1"], notMet: [], verdict: "blocking", snapshots: { app: `s${fields.round}` }, hasHandoff: true, judgement: "", ...fields });

  it("does not see a regression when the same command passes in one repository and never passed in the other", () => {
    const api = checkName("api", "pnpm test");
    const app = checkName("app", "pnpm test");
    expect(regressedChecks([round({ round: 1, passing: [api], failures: [`${app} :: x`] }), round({ round: 2, passing: [api], failures: [`${app} :: y`] })])).toEqual([]);
    expect(regressedChecks([round({ round: 1, passing: [api, app] }), round({ round: 2, passing: [api], failures: [`${app} :: y`] })])).toEqual([app]);
  });

  it("goes back to a round where the check passed, not to a later one where it was already broken", () => {
    const ledger = [round({ round: 1, passing: ["app: lint"] }), round({ round: 2, failures: ["app: lint :: x"] }), round({ round: 3, failures: ["app: lint :: z"] })];
    expect(bestRoundOf(ledger.slice(0, -1), regressedChecks(ledger))?.round).toBe(1);
  });
});

describe("commands Agent Fleet runs itself", () => {
  it("allows a compound command only when every part is allowed and nothing is hidden", () => {
    const allowed = ["pnpm test", "node"];
    expect(["pnpm test --run", 'node -e "a(); b()"', "pnpm test 2>&1", "pnpm test > /dev/null 2>&1", "CI=1 pnpm test && node x.mjs"].filter((command) => !isCommandAllowed(command, allowed))).toEqual([]);
    expect(["pnpm test $(touch x)", 'node -e "`touch x`"', "pnpm test & touch x", "pnpm test\ntouch x", "pnpm test > /etc/x", "pnpm test | tee x", "pnpm test 'open", ""].filter((command) => isCommandAllowed(command, allowed))).toEqual([]);
  });

  it("splits as the shell does", () => {
    expect(parseCommand(`a 'x; y' && b "p | q" || c`).parts).toEqual(["a 'x; y'", `b "p | q"`, "c"]);
  });

  it("tells a proof that fails for the missing feature from one that proves nothing", () => {
    const outcome = (command: string, exitCode: number, tail: string, files: string[] = []) => probeOutcomeOf({ command, exitCode, tail, isTimedOut: false } satisfies CheckResult, (file) => files.includes(file)).outcome;
    expect(outcome("npx vitest run src/vat.test.ts", 1, "No test files found, exiting with code 1")).toBe("unwritten");
    expect(outcome("pytest tests/test_vat.py", 4, "ERROR: file or directory not found: tests/test_vat.py")).toBe("unwritten");
    expect(outcome("node src/cli.mjs --vat", 1, "error: unknown option '--vat'", ["src/cli.mjs"])).toBe("fails");
    expect(outcome("node check.mjs", 1, "expected 11, got 10", ["check.mjs"])).toBe("fails");
    expect(outcome('node -e "process.exit(1"', 1, "[eval]:1\nprocess.exit(1\nSyntaxError: missing )")).toBe("broken");
    expect(outcome("curl -sf localhost:3000/cart", 7, "curl: (7) Failed to connect: Connection refused")).toBe("cannot-run");
    expect(outcome("npx vitest run a.test.ts", 1, "Error: Cannot find package 'vitest' imported from /w", ["a.test.ts"])).toBe("cannot-run");
    expect(outcome("node check.mjs", 0, "ok", ["check.mjs"])).toBe("passes");
  });
});

describe("criteria and changes", () => {
  it("knows a criterion however it was copied", () => {
    const written = "Giỏ hàng hiện giá có VAT — Proof: curl /cart → có priceWithVat";
    expect(new Set([written, "1. Giỏ hàng hiện giá có VAT", "Giỏ hàng hiện giá có VAT.", "Giỏ hàng hiện giá có VAT (kiểm tay)"].map(criterionKey)).size).toBe(1);
    expect(criterionKey("Hoá đơn hiện giá")).not.toBe(criterionKey(written));
  });

  it("shows the person a product file the acceptance command runs, instead of undoing it", () => {
    const diff = "diff --git a/src/cli.mjs b/src/cli.mjs\nindex 1..2\n--- a/src/cli.mjs\n+++ b/src/cli.mjs\n";
    expect(suspectChangesOf(diff, "app", ["./src/cli.mjs"])).toHaveLength(1);
    expect(suspectChangesOf(diff, "app")).toHaveLength(0);
  });
});
