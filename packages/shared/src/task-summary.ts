import { isFenceAfterLabel } from "./code-fence.ts";

const FENCE_PATTERN = /^\s*(?:```|~~~)/;
const DATA_START_PATTERN = /^\s*<<<\s*$/;
const DATA_END_PATTERN = /^\s*>>>\s*$/;
const SUMMARY_LABEL_PATTERN = /^(?:tóm tắt|summary)$/iu;
const KNOWN_LABEL_PATTERN = /^\s*(\**)\s*(done when|xong khi|acceptance criteria|ràng buộc|constraints|hành vi|kiểm chứng|cách trình bày|manual checks when merging|type|tóm tắt|summary)\s*(\**)\s*:\s*(\**)\s*(.*)$/iu;
const SHORT_LABEL_PATTERN = /^\s*\**\s*(\p{Lu}[^.!?,;:`|]{0,58})\s*(?:\**\s*:|:\s*\**)\s*$/u;
const STRUCTURE_LINE_PATTERN = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/;
const SENTENCE_BREAK_PATTERN = /(?<=[.!?…])\s+/u;
const SUMMARY_SENTENCES = 3;

const FILE_EXTENSIONS = "tsx?|jsx?|[mc][tj]s|json|jsonl|s?css|html?|mdx?|ya?ml|py|sql|sh|ps1|bat|cmd|toml|ini|xml|txt|log|csv|lock|vue|svelte|php|java|go|rs|rb|kt|cs|cpp|png|jpe?g|svg|webp";
const PATH_CHARACTERS = String.raw`[\p{L}\p{N}_.@~$\[\]+-]`;
const URL_SOURCE = String.raw`https?:\/\/[^\s\x60)<>]+`;
const PATH_SOURCE = String.raw`(?:[A-Za-z]:)?[\\/]?(?:${PATH_CHARACTERS}+[\\/]+)+${PATH_CHARACTERS}*\.[A-Za-z][A-Za-z0-9]{0,9}`;
const BARE_FILE_SOURCE = String.raw`${PATH_CHARACTERS}+\.(?:${FILE_EXTENSIONS})`;
const ENV_FILE_SOURCE = String.raw`\.env(?:\.[a-z]+)*`;
const FILE_SOURCE = String.raw`(?<![\p{L}\p{N}_.@])(?:${PATH_SOURCE}|${BARE_FILE_SOURCE}|${ENV_FILE_SOURCE})(?![\p{L}\p{N}_])(?::\d+(?:[:-]\d+)?)?`;
const FILE_NAME_PATTERN = new RegExp(String.raw`${URL_SOURCE}|\x60(${FILE_SOURCE})\x60|(${FILE_SOURCE})`, "gu");
const PRODUCT_NAME_PATTERN = /^(?:node|next|vue|nuxt|nest|express|react|angular|ember|backbone|alpine|three|d3|chart|p5|discord|socket|electron|svelte|solid)(?:\.js)?$/i;

const LINE_SUFFIX_PATTERN = /:\d+(?:[:-]\d+)?$/;

export const HIDDEN_FILE_TEXT = "(tệp)";

export interface LabelLine {
  label: string;
  text: string;
}

export function labelLineOf(line: string): LabelLine | null {
  if (STRUCTURE_LINE_PATTERN.test(line)) return null;
  const normalized = line.normalize("NFC");
  const known = KNOWN_LABEL_PATTERN.exec(normalized);
  if (known?.[2]) {
    const isWholeLineBold = Boolean(known[1]) && !known[3] && !known[4];
    const text = known[5] ?? "";
    return { label: known[2], text: isWholeLineBold ? text.replace(/\*+\s*$/, "") : text };
  }
  const label = SHORT_LABEL_PATTERN.exec(normalized)?.[1]?.replace(/\**\s*$/, "");
  return label ? { label, text: "" } : null;
}

export function firstSentences(text: string, count: number): string {
  return text.trim().split(SENTENCE_BREAK_PATTERN).slice(0, count).join(" ");
}

function endsSummary(line: string): boolean {
  return !line.trim() || FENCE_PATTERN.test(line) || DATA_START_PATTERN.test(line) || STRUCTURE_LINE_PATTERN.test(line) || labelLineOf(line) !== null;
}

export function writtenSummaryOf(description: string): string | null {
  const [first = "", ...following] = description.normalize("NFC").trimStart().split(/\r?\n/);
  const labelLine = labelLineOf(first);
  if (!labelLine || !SUMMARY_LABEL_PATTERN.test(labelLine.label)) return null;
  const end = following.findIndex(endsSummary);
  const paragraph = [labelLine.text, ...following.slice(0, end === -1 ? undefined : end)].map((part) => part.trim()).filter(Boolean).join(" ");
  return firstSentences(paragraph, SUMMARY_SENTENCES) || null;
}

export function quotedLinesOf(lines: readonly string[]): boolean[] {
  let quoteEnd: RegExp | null = null;
  return lines.map((line) => {
    if (quoteEnd) {
      if (quoteEnd.test(line)) quoteEnd = null;
      return true;
    }
    if (isFenceAfterLabel(line)) {
      quoteEnd = FENCE_PATTERN;
      return false;
    }
    if (FENCE_PATTERN.test(line)) quoteEnd = FENCE_PATTERN;
    else if (DATA_START_PATTERN.test(line)) quoteEnd = DATA_END_PATTERN;
    return quoteEnd !== null;
  });
}

function isFileName(match: string): boolean {
  if (/^https?:\/\//.test(match)) return false;
  return !match.split(/[\\/]/).every((part) => PRODUCT_NAME_PATTERN.test(part));
}

export function namesFile(text: string): boolean {
  return [...text.matchAll(FILE_NAME_PATTERN)].some((match) => isFileName(match[1] ?? match[0]));
}

function shortFileNameOf(fileName: string): string {
  return fileName.replace(LINE_SUFFIX_PATTERN, "").split(/[\\/]/).at(-1) ?? fileName;
}

export function withShortFileNames(text: string): string {
  return text.replace(FILE_NAME_PATTERN, (match: string, quoted: string | undefined) => {
    if (!isFileName(quoted ?? match)) return match;
    return quoted ? `\`${shortFileNameOf(quoted)}\`` : shortFileNameOf(match);
  });
}

export function withoutFileNames(text: string): string {
  return text.replace(FILE_NAME_PATTERN, (match: string, quoted: string | undefined) => (isFileName(quoted ?? match) ? HIDDEN_FILE_TEXT : match));
}
