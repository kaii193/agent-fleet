const CRITERIA_HEADING_PATTERN = /^\s*(?:#+\s*)?\**\s*(?:done when|xong khi|acceptance criteria)\s*:?\s*\**\s*$/i;
const CRITERION_ITEM_PATTERN = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/;
const PROOF_SECTION_PATTERN = /^##\s*(?:Tiêu chí hoàn thành|Acceptance criteria)\s*$([\s\S]*?)(?=^#{1,2}\s|^Summary:|^\**Verdict:|(?![\s\S]))/im;
const CRITERION_HEADING_PATTERN = /^###\s*(?:\d+\.\s*)?(.+?)\s*$/;
const RESULT_PATTERN = /^\s*\**\s*Kết quả\s*:?\s*\**\s*:?\s*(Đạt|Chưa đạt|Cần người làm|Kiểm tay)(?![\p{L}])/iu;
const IMAGE_PATTERN = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const LOCAL_IMAGE_PATH_PATTERN = /^(?:qc|proof)\/[\w./-]+\.(?:png|jpe?g|webp|gif)$/i;

export const PROOF_SECTION_HEADING = "## Tiêu chí hoàn thành";
export const PERSON_TODO_HEADING = "## Cần người làm";
export const USER_TEST_HEADING = "## Cách người dùng kiểm thử";
const USER_TEST_SECTION_PATTERN = /^##\s*Cách người dùng kiểm thử\s*$([\s\S]*?)(?=^#{1,2}\s|^Summary:|^\**Verdict:|(?![\s\S]))/im;

export type CriterionResult = "met" | "not-met" | "manual";

export interface CriterionProof {
  criterion: string;
  result: CriterionResult;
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

export function acceptanceProofOf(review: string): string | null {
  const section = PROOF_SECTION_PATTERN.exec(review)?.[1]?.trim();
  return section ? section : null;
}

function resultOf(word: string): CriterionResult {
  const lower = word.toLowerCase();
  if (lower === "đạt") return "met";
  if (lower === "kiểm tay" || lower === "cần người làm") return "manual";
  return "not-met";
}

export function criterionProofsOf(section: string): CriterionProof[] {
  const proofs: CriterionProof[] = [];
  let criterion = "";
  for (const line of section.split(/\r?\n/)) {
    const heading = CRITERION_HEADING_PATTERN.exec(line)?.[1];
    if (heading) {
      criterion = heading;
      continue;
    }
    const word = RESULT_PATTERN.exec(line)?.[1];
    if (word && criterion) {
      proofs.push({ criterion, result: resultOf(word) });
      criterion = "";
    }
  }
  return proofs;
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
  const section = USER_TEST_SECTION_PATTERN.exec(review)?.[1]?.trim();
  return section ? section : null;
}
