import { criterionKey, PROOF_SECTION_HEADING } from "@agent-fleet/shared";

// Edits QC's report where each criterion has its own "### <n>. <criterion>" block. Copied program
// output in code fences can hold lines that look like headings, so only lines outside a fence count.

const PROOF_HEADING_PATTERN = /^##\s*(?:Tiêu chí hoàn thành|Acceptance criteria)\s*$/i;
const SECTION_END_PATTERN = /^(?:#{1,2}\s|Summary:|\**Verdict:)/i;
const CLOSING_LINE_PATTERN = /^\s*\**(?:Summary|Verdict)\s*:/i;
const FENCE_PATTERN = /^\s*(?:```|~~~)/;
const BLOCK_HEADING_PATTERN = /^###\s+(.+?)\s*$/;

function unfencedLines(lines: readonly string[]): boolean[] {
  let isFenced = false;
  return lines.map((line) => {
    if (!FENCE_PATTERN.test(line)) return !isFenced;
    isFenced = !isFenced;
    return false;
  });
}

function sectionRange(lines: readonly string[], isOpen: readonly boolean[]): { start: number; end: number } | null {
  const start = lines.findIndex((line, index) => isOpen[index] && PROOF_HEADING_PATTERN.test(line));
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && isOpen[index] && SECTION_END_PATTERN.test(line));
  return { start, end: end < 0 ? lines.length : end };
}

export function withoutProofBlocks(report: string, criteria: readonly string[]): string {
  const lines = report.split(/\r?\n/);
  const isOpen = unfencedLines(lines);
  const range = sectionRange(lines, isOpen);
  if (!range) return report;
  const dropped = new Set(criteria.map(criterionKey));
  let isDropping = false;
  return lines
    .filter((line, index) => {
      if (index <= range.start || index >= range.end) return true;
      const heading = isOpen[index] ? BLOCK_HEADING_PATTERN.exec(line)?.[1] : undefined;
      if (heading) isDropping = dropped.has(criterionKey(heading));
      return !isDropping;
    })
    .join("\n");
}

export function insertProofBlocks(report: string, blocks: readonly string[]): string {
  if (blocks.length === 0) return report;
  const lines = report.split(/\r?\n/);
  const isOpen = unfencedLines(lines);
  const range = sectionRange(lines, isOpen);
  const closing = lines.findIndex((line, index) => isOpen[index] && CLOSING_LINE_PATTERN.test(line));
  // QC left the section out: put it in before its summary, so what was kept is not lost.
  const at = range ? range.end : closing < 0 ? lines.length : closing;
  const added = [...(range ? [] : [PROOF_SECTION_HEADING]), ...blocks.map((block) => block.trim())].join("\n\n");
  return [lines.slice(0, at).join("\n").trimEnd(), added, lines.slice(at).join("\n").trimStart()].filter(Boolean).join("\n\n").trimEnd().concat("\n");
}
