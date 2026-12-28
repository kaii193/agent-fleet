import { isNothingToDo, personTodoText } from "@agent-fleet/shared";

export const AFTER_MERGE_HEADING = "## Làm sau khi merge (không chặn merge)";
export const NOTES_HEADING = "## Ghi chú của agent";

const BOX_SECTION_PATTERN = /^##\s*(?:Manual checks|Cần người làm)/i;
const AFTER_MERGE_SECTION_PATTERN = /^##\s*Làm sau khi merge/i;
const HEADING_PATTERN = /^##\s/;
const ANY_HEADING_PATTERN = /^##(?!#)/;
const BOX_PATTERN = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(\S[\s\S]*)$/;
const BULLET_PATTERN = /^\s*[-*]\s+(\S[\s\S]*)$/;
const LINE_WITH_ENDING_PATTERN = /[^\n]*\n|[^\n]+$/g;
const LINE_ENDING_PATTERN = /\r?\n$/;

export interface TickedBody {
  body: string;
  missing: string[];
}

function linesOf(body: string): string[] {
  return body.match(LINE_WITH_ENDING_PATTERN) ?? [];
}

function linesInSections(lines: readonly string[], section: RegExp): boolean[] {
  let isInside = false;
  return lines.map((line) => {
    const text = line.normalize("NFC");
    if (!ANY_HEADING_PATTERN.test(text)) return isInside;
    if (section.test(text)) isInside = true;
    else if (HEADING_PATTERN.test(text)) isInside = false;
    return false;
  });
}

function boxOf(line: string): { isTicked: boolean; text: string } | null {
  const match = BOX_PATTERN.exec(line.replace(LINE_ENDING_PATTERN, ""));
  return match ? { isTicked: match[2] !== " ", text: (match[4] ?? "").trim() } : null;
}

export function openBoxesOf(body: string): string[] {
  const lines = linesOf(body);
  const areInside = linesInSections(lines, BOX_SECTION_PATTERN);
  return lines.flatMap((line, index) => {
    const box = areInside[index] ? boxOf(line) : null;
    return box && !box.isTicked && !isNothingToDo(box.text) ? [box.text] : [];
  });
}

export function afterMergeTodosOf(body: string): string[] {
  const lines = linesOf(body);
  const areInside = linesInSections(lines, AFTER_MERGE_SECTION_PATTERN);
  return lines.flatMap((line, index) => {
    const item = areInside[index] ? BULLET_PATTERN.exec(line.replace(LINE_ENDING_PATTERN, ""))?.[1] : null;
    return item && !isNothingToDo(item) ? [personTodoText(item)] : [];
  });
}

export function tickBoxes(body: string, items: readonly string[]): TickedBody {
  const lines = linesOf(body);
  const areInside = linesInSections(lines, BOX_SECTION_PATTERN);
  const found = new Set<string>();
  const ticked = lines.map((line, index) => {
    const box = areInside[index] ? boxOf(line) : null;
    if (!box || !items.includes(box.text)) return line;
    found.add(box.text);
    return box.isTicked ? line : line.replace("[ ]", "[x]");
  });
  return { body: ticked.join(""), missing: items.filter((item) => !found.has(item)) };
}
