import { isFenceLine } from "./code-fence.ts";

const CRITERIA_HEADING_PATTERN = /^\s*(?:#+\s*)?\**\s*(?:done when|xong khi|acceptance criteria)\s*:?\s*\**\s*$/i;
const CRITERION_ITEM_PATTERN = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/;
const PROOF_HEADING_PATTERN = /^##\s*(?:Tiêu chí hoàn thành|Acceptance criteria)\s*$/i;
const SECTION_END_PATTERN = /^(?:#{1,2}\s|Summary:|\**Verdict:)/i;
const CRITERION_HEADING_PATTERN = /^###\s*(?:\d+\.\s*)?(.+?)\s*$/;
// The command a verifier gives for a criterion: <sub>Lệnh: `<command>`</sub>.
const COMMAND_PATTERN = /Lệnh\s*:\s*`([^`]+)`/u;
// A file of QC's own output, named as a link or in backticks: ![…](qc/1-cart.png), `qc/1-cart.json`.
const PROOF_FILE_PATTERN = /(?:\]\(|`)(?:\.\/)?(qc\/[^)`\s]+)/gu;
// The line that names those files may also give them as plain text: **Tệp:** qc/1-cart.txt
const PROOF_FILE_LINE_PATTERN = /^\s*(?:[-*]\s+)?\**\s*Tệp\s*\**\s*:\s*\**\s*(.*)$/iu;
const PLAIN_PROOF_FILE_PATTERN = /(?<![\p{L}\p{M}\p{N}_./\\:-])(?:\.\/)?(qc\/[^\s`()[\]*,;]*[\p{L}\p{M}\p{N}_])/gu;
const RESULT_PATTERN = /^\s*\**\s*Kết quả\s*:?\s*\**\s*:?\s*(Đạt|Chưa đạt|Cần người làm|Kiểm tay)(?![\p{L}])/iu;
const CRITERION_PROOF_PATTERN = /^([\s\S]*?)\s*[—–-]+\s*(?:proof|bằng chứng)\s*:\s*([\s\S]*)$/iu;
const IMAGE_PATTERN = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const LOCAL_IMAGE_PATH_PATTERN = /^(?:qc|proof)\/[\w./-]+\.(?:png|jpe?g|webp|gif)$/i;

export const PROOF_SECTION_HEADING = "## Tiêu chí hoàn thành";
export const PERSON_TODO_HEADING = "## Cần người làm";
export const USER_TEST_HEADING = "## Cách người dùng kiểm thử";
const USER_TEST_HEADING_PATTERN = /^##\s*Cách người dùng kiểm thử\s*$/i;

export type CriterionResult = "met" | "not-met" | "manual";

export interface CriterionProof {
  criterion: string;
  result: CriterionResult;
  // The command the verifier says reproduces its proof, when it gave one.
  command?: string | null;
  // Files of QC's own output it named for this criterion, relative to the task's folder.
  files?: string[];
}

export function criteriaOf(description: string): string[] {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((line) => CRITERIA_HEADING_PATTERN.test(line));
  if (start === -1) return [];
  const criteria: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) {
      if (criteria.length > 0) break;
      continue;
    }
    const item = CRITERION_ITEM_PATTERN.exec(line)?.[1]?.trim();
    if (!item) break;
    criteria.push(item);
  }
  return criteria;
}

// A report's sections hold copied program output in code fences, and that output can contain
// lines that look like headings ("## Gia hạn bị từ chối"); only lines outside a fence start or end
// a section.
export function sectionOf(text: string, heading: RegExp): string | null {
  const lines: string[] = [];
  let isInside = false;
  let isFenced = false;
  for (const line of text.split(/\r?\n/)) {
    const isFence = isFenceLine(line, isFenced);
    if (!isFenced && !isFence) {
      if (!isInside && heading.test(line)) {
        isInside = true;
        continue;
      }
      if (isInside && SECTION_END_PATTERN.test(line)) break;
    }
    if (isFence) isFenced = !isFenced;
    if (isInside) lines.push(line);
  }
  const section = lines.join("\n").trim();
  return isInside && section ? section : null;
}

export function acceptanceProofOf(review: string): string | null {
  return sectionOf(review, PROOF_HEADING_PATTERN);
}

function resultOf(word: string): CriterionResult {
  const lower = word.toLowerCase();
  if (lower === "đạt") return "met";
  if (lower === "kiểm tay" || lower === "cần người làm") return "manual";
  return "not-met";
}

function leavesItsFolder(path: string): boolean {
  return path.split(/[\\/]/).includes("..");
}

function proofFilesIn(line: string): string[] {
  const listed = PROOF_FILE_LINE_PATTERN.test(line.normalize("NFC")) ? line.matchAll(PLAIN_PROOF_FILE_PATTERN) : [];
  return [...line.matchAll(PROOF_FILE_PATTERN), ...listed].map((match) => match[1] ?? "").filter((path) => path && !leavesItsFolder(path));
}

// The files of QC's own output that are really there; a name alone proves nothing.
export function existingProofFilesOf(proof: Pick<CriterionProof, "files">, exists: (file: string) => boolean): string[] {
  return (proof.files ?? []).filter(exists);
}

export function criterionProofsOf(section: string): CriterionProof[] {
  const proofs: CriterionProof[] = [];
  let criterion = "";
  let isFenced = false;
  for (const line of section.split(/\r?\n/)) {
    if (isFenceLine(line, isFenced)) {
      isFenced = !isFenced;
      continue;
    }
    if (isFenced) continue;
    const heading = CRITERION_HEADING_PATTERN.exec(line)?.[1];
    if (heading) {
      criterion = heading;
      continue;
    }
    const word = RESULT_PATTERN.exec(line)?.[1];
    if (word && criterion) {
      proofs.push({ criterion, result: resultOf(word), command: null, files: [] });
      criterion = "";
      continue;
    }
    const last = proofs.at(-1);
    if (last && !criterion) last.files = [...new Set([...(last.files ?? []), ...proofFilesIn(line)])];
    const command = COMMAND_PATTERN.exec(line)?.[1]?.trim();
    if (command && last && !last.command) last.command = command;
  }
  return proofs;
}

export interface CriterionSection {
  criterion: string | null;
  result: CriterionResult | null;
  body: string;
}

export function criterionSectionsOf(section: string): CriterionSection[] {
  const sections: { criterion: string | null; result: CriterionResult | null; lines: string[] }[] = [{ criterion: null, result: null, lines: [] }];
  let isFenced = false;
  for (const line of section.split(/\r?\n/)) {
    const current = sections.at(-1);
    if (isFenceLine(line, isFenced)) isFenced = !isFenced;
    const heading = isFenced ? null : CRITERION_HEADING_PATTERN.exec(line)?.[1];
    if (heading) {
      sections.push({ criterion: heading, result: null, lines: [] });
      continue;
    }
    if (!current) continue;
    const word = isFenced ? null : RESULT_PATTERN.exec(line)?.[1];
    if (word && !current.result) current.result = resultOf(word);
    current.lines.push(line);
  }
  return sections.map(({ criterion, result, lines }) => ({ criterion, result, body: lines.join("\n").trim() })).filter(({ criterion, body }) => criterion !== null || body);
}

const PROOF_TEXT_PATTERN = /\b(?:proof|bằng chứng)\s*:|\(kiểm tay\)/iu;

export function criteriaWithoutProof(criteria: readonly string[]): string[] {
  return criteria.filter((criterion) => !PROOF_TEXT_PATTERN.test(criterion));
}

export interface CriterionText {
  outcome: string;
  proof: string | null;
}

export function splitCriterion(line: string): CriterionText {
  const match = CRITERION_PROOF_PATTERN.exec(line.normalize("NFC"));
  if (!match) return { outcome: line.trim(), proof: null };
  return { outcome: (match[1] ?? "").trim(), proof: (match[2] ?? "").trim() || null };
}

// The same criterion however an agent copied it: without its number, its proof or "(kiểm tay)".
export function criterionKey(criterion: string): string {
  return criterion
    .normalize("NFC")
    .replace(/^\s*\d+[.)]\s*/, "")
    .replace(/\s*[—–-]+\s*(?:proof|bằng chứng)\s*:[\s\S]*$/iu, "")
    .replace(/\(kiểm tay\)/giu, "")
    .replace(/[`*_"“”.]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function proofGapOf(review: string, criteria: readonly string[]): string | null {
  if (criteria.length === 0) return null;
  const section = acceptanceProofOf(review);
  if (!section) return `the review has no \`${PROOF_SECTION_HEADING}\` section proving each criterion`;
  const proofs = criterionProofsOf(section);
  const notMet = proofs.filter((proof) => proof.result === "not-met").map((proof) => proof.criterion);
  if (notMet.length > 0) return `these criteria are not shown met yet: ${notMet.join("; ")}`;
  if (proofs.length < criteria.length) return `the review proves ${proofs.length} of the ${criteria.length} criteria; every one needs its own heading and result`;
  return null;
}

// Screenshots live in the task folder (qc/ from the reviewer, proof/ from the developer) and are
// shown only in the Agent Fleet app; only those paths are read, so a review cannot point outside it.
export function localImagesOf(markdown: string): string[] {
  const paths = new Set<string>();
  for (const match of markdown.matchAll(IMAGE_PATTERN)) {
    const path = match[2] ?? "";
    if (LOCAL_IMAGE_PATH_PATTERN.test(path) && !path.includes("..")) paths.add(path);
  }
  return [...paths];
}

export function withoutLocalImages(markdown: string, note: string): string {
  return markdown.replace(IMAGE_PATTERN, (whole, alt: string, path: string) => (LOCAL_IMAGE_PATH_PATTERN.test(path) ? `_(${alt ? `${alt}: ` : ""}${note})_` : whole));
}

// The steps a person follows on the deployed app to see each criterion for themselves, written by
// QC after it tested the feature; they come after the machine's proof and never hold a merge.
export function userTestOf(review: string): string | null {
  return sectionOf(review, USER_TEST_HEADING_PATTERN);
}
