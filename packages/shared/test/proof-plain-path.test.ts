import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as shared from "../src/index.ts";

let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "agent-fleet-proof-path-"));
  mkdirSync(join(folder, "qc"));
  writeFileSync(join(folder, "plan.md"), "plan");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function save(...files: string[]): void {
  for (const file of files) writeFileSync(join(folder, file), "output");
}

function namedIn(line: string): string[] {
  return shared.criterionProofsOf(`### 1. Giỏ hàng có VAT\n\n**Kết quả:** Đạt\n\n${line}\n`)[0]?.files ?? [];
}

function countedIn(line: string): string[] {
  const [proof] = shared.criterionProofsOf(`### 1. Giỏ hàng có VAT\n\n**Kết quả:** Đạt\n\n${line}\n`);
  return proof ? shared.existingProofFilesOf(proof, (file) => existsSync(join(folder, file))) : [];
}

describe("a proof file named on the Tệp line", () => {
  it("counts a plain path whose file exists", () => {
    save("qc/1-check.txt");
    expect(namedIn("**Tệp:** qc/1-check.txt")).toEqual(["qc/1-check.txt"]);
    expect(countedIn("**Tệp:** qc/1-check.txt")).toEqual(["qc/1-check.txt"]);
  });

  it("does not count a plain path whose file does not exist", () => {
    expect(countedIn("**Tệp:** qc/1-check.txt")).toEqual([]);
  });

  it("reads the line however the label and the path are written", () => {
    save("qc/1-check.txt");
    for (const line of ["Tệp: qc/1-check.txt", "- **Tệp:** qc/1-check.txt", "**Tệp**: ./qc/1-check.txt", "**Tệp:** qc/1-check.txt.", "**Tệp:** `qc/1-check.txt`", "**Tệp:** [output](qc/1-check.txt)", "**Tệp:** qc/1-check.txt".normalize("NFD")]) {
      expect(countedIn(line), line).toEqual(["qc/1-check.txt"]);
    }
  });

  it("counts every path on the line once", () => {
    save("qc/1-check.txt", "qc/1-giỏ.png");
    expect(countedIn("**Tệp:** qc/1-check.txt, qc/1-giỏ.png, `qc/1-check.txt`")).toEqual(["qc/1-check.txt", "qc/1-giỏ.png"]);
  });

  it("does not count a plain path in ordinary text", () => {
    save("qc/1-check.txt");
    expect(countedIn("**Đã thử:** mở qc/1-check.txt rồi đọc")).toEqual([]);
  });

  it("refuses a path that leaves the folder, in every form", () => {
    for (const line of ["**Tệp:** qc/../plan.md", "**Tệp:** `qc/../plan.md`", "![plan](qc/../plan.md)", "**Tệp:** `qc/..\\plan.md`"]) expect(countedIn(line), line).toEqual([]);
  });
});
