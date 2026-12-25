import type { ProofCheck, Task } from "@agent-fleet/shared";
import { criteriaOf, criterionKey, mergeReasonsText, personTodoText, readSuspectChange, shortSetupTextsOf, suspectTodoOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { manualCheckNotesOf, manualChecksDoneOf } from "../src/pr-reviewer.ts";
import { suspectChangesOf } from "../src/suspect-changes.ts";
import { isProven, manualCriteriaOf, unprovenReasonsOf } from "../src/task-coordinator.ts";

const CRITERIA = ["a works — Proof: x", "b works — Proof: y"];
const checkOf = (criterion: string, strength: ProofCheck["strength"]): ProofCheck => ({ criterion, strength, command: null, detail: "" });
const provenTask = { description: "", criteria: CRITERIA, reviewVerdict: "clear", proofChecks: CRITERIA.map((criterion) => checkOf(criterion, "rerun")), isCodeUnreviewed: false, suspectChanges: [] } as unknown as Task;
const testLines = (count: number) => Array.from({ length: count }, (_, index) => `shop: \`tests/old-${index}.test.ts\` (existing test changed)`);

function wasProvenBefore(task: Task): boolean {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const isRerunEverywhere = (task.proofChecks ?? []).every((check) => check.strength === "rerun");
  return criteria.length > 0 && task.reviewVerdict === "clear" && isRerunEverywhere && manualCriteriaOf(task).length === 0 && !task.isCodeUnreviewed && (task.suspectChanges ?? []).length === 0;
}

describe("unprovenReasonsOf", () => {
  it("agrees with the old rule in every combination of conditions", () => {
    const manual = "c looks right (kiểm tay)";
    const criteriaCases = [[], CRITERIA, [...CRITERIA, manual]];
    const checkCases = [undefined, [], [checkOf("a works", "rerun")], [checkOf("a works", "weak")], [checkOf("a works", "failed")], [checkOf(manual, "weak")]];
    let compared = 0;
    for (const criteria of criteriaCases) for (const proofChecks of checkCases) for (const reviewVerdict of ["clear", "blocking", null]) for (const isCodeUnreviewed of [undefined, false, true]) for (const suspectChanges of [undefined, [], testLines(1)]) {
      const task = { ...provenTask, criteria, proofChecks, reviewVerdict, isCodeUnreviewed, suspectChanges } as unknown as Task;
      expect(isProven(task)).toBe(wasProvenBefore(task));
      compared += 1;
    }
    expect(compared).toBe(486);
    expect(criterionKey(manual)).toBe("c looks right");
  });

  it("names the number of changed tests and no missing criterion when every criterion is proven", () => {
    expect(mergeReasonsText(unprovenReasonsOf({ ...provenTask, suspectChanges: testLines(11) }))).toBe("PR sửa 11 file test cũ · Cần bạn xem rồi merge");
  });

  it("does not count a criterion checked by hand as one that was not run again", () => {
    const manual = "c looks right (kiểm tay)";
    const task = { ...provenTask, criteria: [...CRITERIA, manual], proofChecks: [checkOf(manual, "weak"), checkOf("a works", "weak")] };

    expect(unprovenReasonsOf(task).map((reason) => reason.text)).toEqual(["1 tiêu chí chưa được chạy lại", "1 tiêu chí cần bạn kiểm tay"]);
  });
});

describe("the boxes of a changed file", () => {
  const diff = ["diff --git a/tests/a.test.ts b/tests/a.test.ts\nindex 1..2", "diff --git a/tests/b.test.ts b/tests/b.test.ts\ndeleted file mode 100644", "diff --git a/vitest.config.ts b/vitest.config.ts\nindex 1..2", "diff --git a/run.mjs b/run.mjs\nindex 1..2", "diff --git a/src/fake-api.ts b/src/fake-api.ts\nnew file mode 100644"].join("\n");

  it("can be read back from what the daemon writes", () => {
    const changes = suspectChangesOf(diff, "shop", ["run.mjs"]).map((line) => readSuspectChange(personTodoText(suspectTodoOf(line))));

    expect(changes.map((change) => [change?.path, change?.kind, change?.verb])).toEqual([["tests/a.test.ts", "test", "changed"], ["tests/b.test.ts", "test", "deleted"], ["vitest.config.ts", "config", "changed"], ["run.mjs", "acceptance", "changed"], ["src/fake-api.ts", "mock", "added"]]);
  });

  it("are read from a box a person labelled", () => {
    const line = "shop: `test/a.test.ts` (existing test changed)";

    expect(readSuspectChange(`[before-merge] ${suspectTodoOf(line)}`)).toEqual(readSuspectChange(line));
  });

  it("are counted on the card while other boxes keep their words", () => {
    const todos = [...testLines(11).map(suspectTodoOf), 'Kiểm tay tiêu chí "x": y', "Thêm khoá"];

    expect(shortSetupTextsOf(todos)).toEqual(["Thêm khoá", "1 tiêu chí cần bạn kiểm tay", "PR sửa 11 file test cũ"]);
    expect(shortSetupTextsOf(["Thêm khoá"])).toEqual(["Thêm khoá"]);
  });
});

describe("manualCheckNotesOf", () => {
  it("reads the first line under each check the agent did", () => {
    const [first = "", second = "", third = ""] = testLines(3).map(suspectTodoOf);
    const report = `# Review\n\n## Manual checks done\n- ${first}\n  - Chỉ đổi tên hàm, phép kiểm giữ nguyên.\n  \`\`\`\n  ok\n  \`\`\`\n- ${second}\n- ${third}\n  \`\`\`\n  3 passed\n  \`\`\`\n\nSummary: ok\nVerdict: clear\n`;
    const done = manualChecksDoneOf(report, [first, second, third]);

    expect(manualCheckNotesOf(report, done)).toEqual([{ check: first, note: "Chỉ đổi tên hàm, phép kiểm giữ nguyên." }, { check: third, note: "3 passed" }]);
  });
});
