import type { LedgerRound, RunEvent } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { judgeProgress } from "../src/progress.ts";
import { triedFrom } from "../src/tried.ts";

const round = (fields: Partial<LedgerRound> & { round: number }): LedgerRound => ({ at: "", diffHash: { app: `h${fields.round}` }, files: {}, failures: [], passing: [], met: [], notMet: ["c1"], verdict: "blocking", snapshots: {}, hasHandoff: true, judgement: "", ...fields });

describe("judgeProgress: rounds that only find new failures", () => {
  it("counts one round of new failures as information, a second in a row as no progress", () => {
    const ledger = [round({ round: 1, failures: ["e1"] }), round({ round: 2, failures: ["e2"] }), round({ round: 3, failures: ["e3"] })];
    expect(judgeProgress(ledger.slice(0, 2)).kind).toBe("progress");
    const third = judgeProgress(ledger);
    expect(third.kind).toBe("no-progress");
    expect(third.reason).toContain("a second round in a row that only found new failures");
  });

  it("still counts new failures as progress when fewer checks fail, or when a criterion is met in between", () => {
    expect(judgeProgress([round({ round: 1, failures: ["e1", "e2"] }), round({ round: 2, failures: ["e3", "e4"] }), round({ round: 3, failures: ["e5"] })]).kind).toBe("progress");
    expect(judgeProgress([round({ round: 1, failures: ["e1"] }), round({ round: 2, failures: ["e2"], met: ["c1"] }), round({ round: 3, failures: ["e3"], met: ["c1"] })]).kind).toBe("progress");
  });
});

describe("triedFrom", () => {
  it("lists each change followed by a check that still failed, from the run's events, not from what the agent said", () => {
    const events: RunEvent[] = [
      { kind: "tool-call", toolUseId: "1", toolName: "Edit", inputSummary: JSON.stringify({ file_path: "/w/src/price.ts" }) },
      { kind: "tool-result", toolUseId: "1", isError: false, summary: "ok" },
      { kind: "tool-call", toolUseId: "2", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) },
      { kind: "tool-result", toolUseId: "2", isError: true, summary: "FAIL price.test.ts\nError: expected 10 to be 12" },
      { kind: "assistant-text", text: "That should fix it." },
      { kind: "tool-call", toolUseId: "3", toolName: "Write", inputSummary: JSON.stringify({ file_path: "/w/src/vat.ts" }) },
      { kind: "tool-result", toolUseId: "3", isError: false, summary: "ok" },
      { kind: "tool-call", toolUseId: "4", toolName: "Bash", inputSummary: JSON.stringify({ command: "pnpm test" }) },
      { kind: "tool-result", toolUseId: "4", isError: false, summary: "Tests: 5 passed" },
    ];
    const tried = triedFrom(events, "run abc");
    expect(tried).toHaveLength(1);
    expect(tried[0]).toContain("changed price.ts → `pnpm test` still failed");
    expect(tried[0]).toContain("expected <n> to be <n>");
    expect(tried[0]).toContain("run abc");
  });
});
