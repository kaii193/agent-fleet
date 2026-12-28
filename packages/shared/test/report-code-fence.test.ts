import { describe, expect, it } from "vitest";
import * as shared from "../src/index.ts";

const FENCE = "```";

function criterion(number: number, evidence: string[]): string[] {
  return [`### ${number}. Tiêu chí ${number}`, "", "**Kết quả:** Đạt", "", ...evidence, "", `**Tệp:** qc/${number}-check.txt`, "", `<sub>Lệnh: \`node check-${number}.mjs\`</sub>`, ""];
}

function reportWith(opening: string[]): string {
  const output = [...opening, "## a heading in the output", "**Kết quả:** Chưa đạt", FENCE];
  return ["## Tiêu chí hoàn thành", "", ...criterion(1, output), ...criterion(2, ["**Bằng chứng:**", FENCE, "PASS", FENCE]), ...criterion(3, ["**Bằng chứng:** thấy đúng"]), "## Cần người làm", "", "- None"].join("\n");
}

const OPENINGS: Array<[string, string[]]> = [
  ["on a line of its own", ["**Bằng chứng:**", FENCE]],
  ["on the line of its label", [`**Bằng chứng:** ${FENCE}`]],
  ["on the line of its label, with a language", [`**Bằng chứng**: ${FENCE}http`]],
  ["after a plain label in a list", [`- Bằng chứng: ${FENCE}text`]],
];

describe("a report whose code block opens", () => {
  it.each(OPENINGS)("%s keeps the files and the command of every criterion", (_where, opening) => {
    const section = shared.acceptanceProofOf(reportWith(opening)) ?? "";

    expect(shared.criterionProofsOf(section)).toEqual([1, 2, 3].map((number) => ({ criterion: `Tiêu chí ${number}`, result: "met", command: `node check-${number}.mjs`, files: [`qc/${number}-check.txt`] })));
    expect(section).not.toContain("Cần người làm");
  });

  it.each(OPENINGS)("%s keeps one section for each criterion", (_where, opening) => {
    const sections = shared.criterionSectionsOf(shared.acceptanceProofOf(reportWith(opening)) ?? "");

    expect(sections.map(({ criterion: name, result }) => [name, result])).toEqual([1, 2, 3].map((number) => [`Tiêu chí ${number}`, "met"]));
  });

  it("does not end at a line of the output that looks like such a label", () => {
    const section = shared.acceptanceProofOf(reportWith([FENCE, `log: ${FENCE}`])) ?? "";

    expect(shared.criterionProofsOf(section)).toHaveLength(3);
  });

  it("does not take a code span inside a sentence for a code block", () => {
    const section = shared.acceptanceProofOf(reportWith([`In ra: ${FENCE}PASS${FENCE}`, "", FENCE])) ?? "";

    expect(shared.criterionProofsOf(section)).toHaveLength(3);
  });
});

describe("a task description whose code block opens on the line of its label", () => {
  it("quotes only the block", () => {
    expect(shared.quotedLinesOf([`Kiểm chứng: ${FENCE}`, "pnpm test", FENCE, "Xong khi:"])).toEqual([false, true, true, false]);
  });
});
