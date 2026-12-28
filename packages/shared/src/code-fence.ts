const FENCE_PATTERN = /^\s*(?:```|~~~)/;
// Agents also open a block on the line of its label: **Bằng chứng:** ```
const FENCE_AFTER_LABEL_PATTERN = /^[^`]*:\s*\**\s*(?:```|~~~)[\w+-]*\s*$/;

export function isFenceAfterLabel(line: string): boolean {
  return !FENCE_PATTERN.test(line) && FENCE_AFTER_LABEL_PATTERN.test(line);
}

// Whether this line opens a code block, or closes the one the reader is in.
export function isFenceLine(line: string, isInFence: boolean): boolean {
  return FENCE_PATTERN.test(line) || (!isInFence && isFenceAfterLabel(line));
}
