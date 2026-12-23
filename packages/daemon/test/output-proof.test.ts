import { criterionProofsOf, type Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { criteriaWithoutProof, handoverGaps, planProofs } from "../src/handover-gate.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";
import { readReadinessVerdict } from "../src/task-scheduler.ts";
import { taskOutcomesOf } from "../src/task-sweep.ts";

describe("criterionProofsOf", () => {
  it("reads the command QC gives to check each criterion again", () => {
    const proofs = criterionProofsOf("### 1. Giỏ hàng có VAT\n\n**Kết quả:** Đạt\n\n**Bằng chứng:**\n\n```\nLệnh: `fake`\n```\n\n<sub>Lệnh: `pnpm test cart`</sub>\n\n### 2. Hoá đơn\n\n**Kết quả:** Đạt\n\n<sub>Lệnh: không có</sub>\n");
    expect(proofs).toEqual([
      { criterion: "Giỏ hàng có VAT", result: "met", command: "pnpm test cart", files: [] },
      { criterion: "Hoá đơn", result: "met", command: null, files: [] },
    ]);
  });

  it("reads the files of QC's own output named for each criterion", () => {
    const proofs = criterionProofsOf("### 1. Giỏ hàng\n\n**Kết quả:** Đạt\n\n![giỏ hàng](qc/1-cart.png)\n\n**Tệp:** `qc/1-cart.json`\n\n### 2. Hoá đơn\n\n**Kết quả:** Chưa đạt\n");
    expect(proofs.map((proof) => proof.files)).toEqual([["qc/1-cart.png", "qc/1-cart.json"], []]);
  });
});

describe("suspectChangesOf", () => {
  const block = (path: string, mode = "") => `diff --git a/${path} b/${path}\n${mode}index 1..2\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`;
  it("lists existing tests and CI changed or deleted, and fakes added outside the tests; not new tests or product code", () => {
    const diff = [block("src/cart.ts"), block("src/cart.test.ts"), block("tests/new.test.ts", "new file mode 100644\n"), block(".github/workflows/ci.yml"), block("tests/old.py", "deleted file mode 100644\n"), block("src/payment-fake.ts", "new file mode 100644\n"), block("tests/mocks/api.ts", "new file mode 100644\n")].join("");
    const lines = suspectChangesOf(diff, "app");
    expect(lines).toEqual([
      "app: `src/cart.test.ts` (existing test changed)",
      "app: `.github/workflows/ci.yml` (CI or test config changed)",
      "app: `tests/old.py` (existing test deleted)",
      "app: `src/payment-fake.ts` (mock, fake or stub added outside the tests)",
    ]);
  });
});

describe("readReadinessVerdict and the gate: parts of the request no criterion covers", () => {
  it("reads Uncovered, treats none as covered, and the gate names what is not covered", () => {
    const base = "Risk: low\nCommit: feat(x): y\nIssue: not-required\nReasons: small";
    expect(readReadinessVerdict(`${base}\nUncovered: none`)?.uncovered).toBeNull();
    expect(readReadinessVerdict(base)?.uncovered).toBeNull();
    const verdict = readReadinessVerdict(`${base}\nUncovered: the invoice shows VAT`);
    expect(verdict?.uncovered).toBe("the invoice shows VAT");
    const task = { criteria: [], description: "x\n\nDone when:\n- cart — Proof: curl the cart", goal: null, acceptance: [], parentId: null, integrationBranch: null, fixesPullRequest: null } as unknown as Task;
    expect(handoverGaps(task, { landsByPullRequest: true, rescuerActs: true, developerCommands: ["*"], uncovered: verdict?.uncovered ?? null })[0]).toContain("the invoice shows VAT");
  });
});

describe("taskOutcomesOf", () => {
  it("counts pull requests merged as Agent Fleet left them, changed by a person first, and tasks reopened, over the last days", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    const landing = (changedByPerson: boolean | null, settledAt: string) => ({ projectId: "p", branch: "b", prUrl: "u", autoMerge: false, state: "merged", note: null, settledAt, changedByPerson });
    const tasks = [
      { landings: [landing(false, "2026-12-21T00:00:00Z"), landing(true, "2026-12-20T00:00:00Z"), landing(null, "2026-12-01T00:00:00Z")], reopenedAt: "2026-12-21T00:00:00Z" },
      { landings: [], reopenedAt: null },
    ] as unknown as Task[];
    expect(taskOutcomesOf(tasks, now)).toEqual({ days: 7, merged: 2, mergedAsIs: 1, changedByPerson: 1, reopened: 1, specEscapes: [] });
  });
});

describe("readReadinessVerdict: the task itself, checked at intake", () => {
  it("reads each spec problem as a question and the command planned for each criterion", () => {
    const verdict = readReadinessVerdict("Risk: low\nCommit: feat(x): y\nIssue: not-required\nReasons: small\nUncovered: none\nSpec: which price is right, with VAT or without? ; the screen /admin/report does not exist\nProof 1: `pnpm test cart`\nProof 2: none   (for: the page looks right)\nProof 3: `node -e \"process.exit(1)\"`");
    expect(verdict?.specProblems).toEqual(["which price is right, with VAT or without?", "the screen /admin/report does not exist"]);
    expect(verdict?.proofPlan).toEqual(["pnpm test cart", null, 'node -e "process.exit(1)"']);
    expect(readReadinessVerdict("Risk: low\nSpec: none")?.specProblems).toEqual([]);
    expect(readReadinessVerdict("Risk: low")?.proofPlan).toBeNull();
  });

  it("turns each spec problem into a gap at the handover gate", () => {
    const task = { criteria: ["c1 — Proof: a script prints it"], description: "", goal: null, acceptance: [], parentId: null, integrationBranch: null, fixesPullRequest: null } as unknown as Task;
    expect(handoverGaps(task, { landsByPullRequest: true, rescuerActs: true, developerCommands: ["*"], specProblems: ["which price is right?"] })).toEqual(["The task itself needs its author: which price is right?"]);
  });
});

describe("planProofs and criteriaWithoutProof", () => {
  it("asks each criterion for its proof, and judges each planned command by what it did on the target branch", () => {
    expect(criteriaWithoutProof(["a — Proof: curl /cart has vat", "b — bằng chứng: ảnh giỏ hàng", "c (kiểm tay)", "d"])).toEqual(["d"]);
    const { proofPlan, problems } = planProofs(["a", "b", "c", "d (kiểm tay)", "e"], ["node a.mjs", "node b.mjs", "python c.py", null, null], [
      { command: "node a.mjs", outcome: "fails", detail: "missing" },
      { command: "node b.mjs", outcome: "passes", detail: "ok" },
    ], ["node"]);
    expect(proofPlan.map((proof) => proof.status)).toEqual(["fails", "passes", "cannot-run", "manual", "none"]);
    expect(problems).toHaveLength(3);
  });
});
