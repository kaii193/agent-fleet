import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerRound, Task } from "@agent-fleet/shared";
import { DEFAULT_ANTI_STUCK } from "@agent-fleet/shared";
import { antiStuckSchema } from "../src/state-store.ts";
import { describe, expect, it } from "vitest";
import { classifyCheckFailure } from "../src/check-compare.ts";
import { runGit } from "../src/git.ts";
import { readBlocked, readGoalVerdict, readQuestions } from "../src/goal-verdict.ts";
import { bestRoundOf, changedFilesOf, changesDependencies, fingerprintFailure, judgeProgress, matchingPaths, regressedChecks } from "../src/progress.ts";
import { handoffSectionsOf, hasHandoffFor, renderRoundContext } from "../src/round-context.ts";
import { restoreSnapshot, snapshotWorktree } from "../src/snapshot.ts";
import { plainStopLine, renderStopReport } from "../src/stop-report.ts";

function round(fields: Partial<LedgerRound> & { round: number }): LedgerRound {
  return { at: "2026-12-22T00:00:00.000Z", diffHash: { calc: `h${fields.round}` }, files: {}, failures: [], passing: [], met: [], notMet: [], verdict: "blocking", snapshots: {}, hasHandoff: true, judgement: "", ...fields };
}

describe("fingerprintFailure", () => {
  it("reads the same failure the same way when numbers, ids and paths change", () => {
    const first = fingerprintFailure("node accept.mjs", "feature: fake 1\nAssertionError: expected 'fake 1' to be 'real' at /tmp/a1b2c3d4e5/x.ts:12\n1 failed in 0.31s");
    const second = fingerprintFailure("node accept.mjs", "feature: fake 2\nAssertionError: expected 'fake 2' to be 'real' at /tmp/ffeeddccbb/x.ts:40\n1 failed in 0.52s");
    expect(first).toBe(second);
    expect(fingerprintFailure("node accept.mjs", "TypeError: cannot read x")).not.toBe(first);
  });
});

describe("judgeProgress", () => {
  it("counts the first round as progress", () => {
    expect(judgeProgress([round({ round: 1, failures: ["a"] })]).kind).toBe("progress");
  });

  it("is not fooled by a changed diff alone", () => {
    const ledger = [round({ round: 1, failures: ["a"] }), round({ round: 2, failures: ["a"] }), round({ round: 3, failures: ["a"] })];
    const judgement = judgeProgress(ledger);
    expect(judgement.kind).toBe("no-progress");
    expect(judgement.streak).toBe(2);
  });

  it("calls an unchanged worktree no progress even when the verifier reports a newly met criterion", () => {
    const ledger = [round({ round: 1, diffHash: { calc: "same" } }), round({ round: 2, diffHash: { calc: "same" }, met: ["c1"] })];
    expect(judgeProgress(ledger).kind).toBe("no-progress");
  });

  it("counts a newly met criterion or a failure never seen before as progress", () => {
    expect(judgeProgress([round({ round: 1, failures: ["a"] }), round({ round: 2, met: ["c1"], failures: ["a"] })]).kind).toBe("progress");
    expect(judgeProgress([round({ round: 1, failures: ["a"] }), round({ round: 2, failures: ["b"] })]).kind).toBe("progress");
  });

  it("does not count new failures on top of the old ones as progress", () => {
    const judgement = judgeProgress([round({ round: 1, failures: ["a"] }), round({ round: 2, failures: ["a", "b"] })]);
    expect(judgement.kind).toBe("no-progress");
    expect(judgement.reason).toContain("breakage");
  });

  it("finds a return to an earlier state without more criteria met", () => {
    const ledger = [round({ round: 1, diffHash: { calc: "A" }, failures: ["a"] }), round({ round: 2, diffHash: { calc: "B" }, failures: ["b"] }), round({ round: 3, diffHash: { calc: "A" }, failures: ["a"] })];
    expect(judgeProgress(ledger).kind).toBe("oscillating");
  });

  it("resets the streak when a round makes progress", () => {
    const ledger = [round({ round: 1, failures: ["a"] }), round({ round: 2, failures: ["a"] }), round({ round: 3, met: ["c1"], failures: ["a"] })];
    expect(judgeProgress(ledger)).toMatchObject({ kind: "progress", streak: 0 });
  });
});

describe("snapshots and regressions", () => {
  it("picks the round with the most criteria met, the latest on a tie", () => {
    const ledger = [round({ round: 1, met: ["a"], snapshots: { calc: "s1" } }), round({ round: 2, met: ["a", "b"], snapshots: { calc: "s2" } }), round({ round: 3, met: ["a", "b"], snapshots: { calc: "s3" } }), round({ round: 4, met: ["a"], snapshots: { calc: "s4" } })];
    expect(bestRoundOf(ledger)?.round).toBe(3);
  });

  it("finds a gate that passed before and fails now", () => {
    const ledger = [round({ round: 1, passing: ["node gate.mjs"] }), round({ round: 2, failures: ["node gate.mjs :: <n> lint error"] })];
    expect(regressedChecks(ledger)).toEqual(["node gate.mjs"]);
  });

  it("saves and restores a worktree, including new and deleted files, without moving its branch", async () => {
    const repo = await mkdtemp(join(tmpdir(), "agent-fleet-snapshot-test-"));
    await runGit(["init", "-q", "-b", "main"], repo);
    await runGit(["config", "core.autocrlf", "false"], repo);
    await writeFile(join(repo, "keep.txt"), "v1\n");
    await writeFile(join(repo, "gone.txt"), "will be deleted\n");
    await runGit(["add", "-A"], repo);
    await runGit(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init"], repo);
    const head = (await runGit(["rev-parse", "HEAD"], repo)).trim();
    await writeFile(join(repo, "keep.txt"), "good\n");
    await writeFile(join(repo, "added.txt"), "added in the good round\n");
    const commit = await snapshotWorktree(repo, "refs/agent-fleet/test/round-1-calc", "round 1");
    await writeFile(join(repo, "keep.txt"), "broken\n");
    await writeFile(join(repo, "later.txt"), "added later\n");
    await runGit(["rm", "-q", "--cached", "gone.txt"], repo).catch(() => "");
    await writeFile(join(repo, "gone.txt"), "will be deleted\n");
    await restoreSnapshot(repo, commit);
    expect(await readFile(join(repo, "keep.txt"), "utf8")).toBe("good\n");
    expect(await readFile(join(repo, "added.txt"), "utf8")).toBe("added in the good round\n");
    expect(existsSync(join(repo, "later.txt"))).toBe(false);
    expect((await runGit(["rev-parse", "HEAD"], repo)).trim()).toBe(head);
    expect((await runGit(["rev-parse", "refs/agent-fleet/test/round-1-calc"], repo)).trim()).toBe(commit);
  });
});

describe("classifyCheckFailure", () => {
  const result = (tail: string, exitCode = 1) => ({ command: "x", exitCode, tail, isTimedOut: false });
  it("separates failures a code change can fix from the rest", () => {
    expect(classifyCheckFailure(result("AssertionError: expected 2 to be 3"))).toBe("code");
    expect(classifyCheckFailure(result("Error: connect ECONNREFUSED 127.0.0.1:5439"))).toBe("transient");
    expect(classifyCheckFailure(result("HTTP 429 Too Many Requests"))).toBe("transient");
    expect(classifyCheckFailure(result("bash: pnpm: command not found", 127))).toBe("permission");
    expect(classifyCheckFailure(result("KeyError: 'OPENAI_API_KEY'"))).toBe("environment");
    expect(classifyCheckFailure(result("Error: environment variable DATABASE_URL is not set"))).toBe("environment");
    expect(classifyCheckFailure(result("all good", 0))).toBe("code");
  });
  it("does not take a line number or a duration for a server that is down", () => {
    expect(classifyCheckFailure(result("SyntaxError: Unexpected token '<<'\n    at afterLoad (node:internal/modules/esm/loader:502:29)"))).toBe("code");
    expect(classifyCheckFailure(result("duration_ms 12.502"))).toBe("code");
    expect(classifyCheckFailure(result("GET /health returned 502"))).toBe("transient");
  });
});

describe("the developer's way out", () => {
  it("reads blocked reports and questions from the final message", () => {
    const message = "Tried twice.\nQuestion: show prices with VAT? — assumed: yes — impact: high\n- Question: name the button Lưu or Save? — assumed: Lưu — impact: low\nGoal: blocked — environment: `psql: could not connect to server` on port 5439";
    expect(readBlocked(message)).toEqual({ kind: "environment", reason: "`psql: could not connect to server` on port 5439" });
    expect(readGoalVerdict(message)).toMatchObject({ isMet: false });
    expect(readQuestions(message)).toEqual([
      { question: "show prices with VAT?", assumed: "yes", impact: "high" },
      { question: "name the button Lưu or Save?", assumed: "Lưu", impact: "low" },
    ]);
    expect(readBlocked("Goal: not met — still failing")).toBeNull();
    expect(readBlocked("Goal: blocked — because")).toBeNull();
  });
});

describe("round context", () => {
  const handoff = ["## Round 1", "### Tried", "a", "### Ruled out", "- approach X: output shows Y", "### Next", "b", "", "## Round 2", "### Tried", "c", "", "## Round 3", "### Tried", "d", "", "## Round 4", "### Tried", "e"].join("\n");
  it("keeps the last three hand-over notes in full and only what was ruled out from older ones", () => {
    expect(handoffSectionsOf(handoff).map((section) => section.round)).toEqual([1, 2, 3, 4]);
    expect(hasHandoffFor(handoff, 3)).toBe(true);
    expect(hasHandoffFor(handoff, 5)).toBe(false);
    const text = renderRoundContext([round({ round: 1, met: ["c1"], failures: ["a"] })], handoff, "Work only on criterion 2.");
    expect(text).toContain("Round 1: - approach X: output shows Y");
    expect(text).not.toContain("### Tried\na");
    expect(text).toContain("## Round 4");
    expect(text).toContain("Work only on criterion 2.");
    expect(text).toContain("- c1");
  });
});

describe("stop report", () => {
  it("tells the person what is met, what was spent, why it stopped and what they can do", () => {
    const task = { title: "Make it real", spent: { rounds: 5, runs: 11, costUsd: 3.2, activeMs: 3_600_000, granted: 0 }, ledger: [round({ round: 4, met: ["c1"], notMet: ["c2"], judgement: "no progress" }), round({ round: 5, met: ["c1"], notMet: ["c2"], judgement: "no progress" })], questions: [] } as unknown as Task;
    const report = renderStopReport(task, "stalled", "Two rounds without progress.", { rounds: 8, hours: 6, costUsd: null }, ["c1", "c2"]);
    expect(report).toContain("| c1 | đạt | 4 |");
    expect(report).toContain("| c2 | chưa đạt | — |");
    expect(report).toContain("5/8 vòng");
    expect(report).toContain("Two rounds without progress.");
    expect(report).toContain("Pass → Done");
    expect(plainStopLine("stalled", task, { rounds: 8, hours: 6, costUsd: null })).toContain("1/2 tiêu chí");
  });
});

describe("collision paths", () => {
  it("reads changed files from a diff and matches exclusive and dependency paths", () => {
    const files = changedFilesOf("diff --git a/apps/api/openapi.yaml b/apps/api/openapi.yaml\n+x\ndiff --git a/package.json b/package.json\n+y\ndiff --git a/src/a.ts b/src/a.ts\n");
    expect(files).toEqual(["apps/api/openapi.yaml", "package.json", "src/a.ts"]);
    expect(matchingPaths(files, ["**/openapi.yaml", "**/migrations/**"])).toEqual(["apps/api/openapi.yaml"]);
    expect(matchingPaths(["db/migrations/001.sql"], ["**/migrations/**"])).toEqual(["db/migrations/001.sql"]);
    expect(changesDependencies(files)).toBe(true);
    expect(changesDependencies(["src/a.ts"])).toBe(false);
  });
});

describe("anti-stuck settings", () => {
  it("default to enforcing, 8 rounds and 6 hours, the probe on, resuming sessions off, and fill what team.json leaves out", () => {
    expect(DEFAULT_ANTI_STUCK).toMatchObject({ policy: "enforce", budget: { rounds: 8, hours: 6, costUsd: null }, probeAcceptance: true, resumeSessions: false, escalationModel: null });
    expect(antiStuckSchema.parse({ policy: "shadow" })).toEqual({ ...DEFAULT_ANTI_STUCK, policy: "shadow" });
  });
});
