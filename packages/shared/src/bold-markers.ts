type ClosingStrength = "certain" | "possible" | "none";

interface BoldMarker {
  start: number;
  length: number;
  canOpen: boolean;
  closing: ClosingStrength;
  touchesPath: boolean;
}

interface BoldPair {
  opener: BoldMarker;
  closer: BoldMarker;
}

const CODE_SPAN_PATTERN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const MARKER_PATTERN = /(?<!\*)\*{2,3}(?!\*)/g;
const ENDS_WITH_WORD_PATTERN = /[\p{L}\p{M}\p{N}]$/u;
const STARTS_WITH_WORD_PATTERN = /^[\p{L}\p{N}]/u;
const STARTS_WITH_LETTER_PATTERN = /^\p{L}/u;

function hideStarsInCode(text: string): string {
  return text.replace(CODE_SPAN_PATTERN, (code) => code.replaceAll("*", "x"));
}

function canOpenBold(before: string, after: string): boolean {
  if (ENDS_WITH_WORD_PATTERN.test(before) || !/^\S/.test(after)) return false;
  const isGlob = after.startsWith("/*") || (before.endsWith("/") && after.startsWith("/"));
  return !isGlob;
}

function closingStrengthOf(before: string, after: string): ClosingStrength {
  if (!/\S$/.test(before)) return "none";
  if (STARTS_WITH_WORD_PATTERN.test(after)) return ENDS_WITH_WORD_PATTERN.test(before) && STARTS_WITH_LETTER_PATTERN.test(after) ? "possible" : "none";
  if (!before.endsWith("/")) return "certain";
  return after.startsWith("/") ? "none" : "possible";
}

function boldMarkersOf(text: string): BoldMarker[] {
  return [...text.matchAll(MARKER_PATTERN)].map(({ 0: stars, index }) => {
    const before = text.slice(0, index);
    const after = text.slice(index + stars.length);
    return { start: index, length: stars.length, canOpen: canOpenBold(before, after), closing: closingStrengthOf(before, after), touchesPath: before.endsWith("/") || after.startsWith("/") };
  });
}

function closerOf(opener: BoldMarker, later: readonly BoldMarker[]): BoldMarker | undefined {
  const nextOpener = later.findIndex(({ canOpen, closing }) => canOpen && closing === "none");
  const candidates = nextOpener === -1 ? later : later.slice(0, nextOpener);
  const certain = candidates.find(({ closing }) => closing === "certain");
  if (certain || opener.touchesPath) return certain;
  return candidates.find(({ closing }) => closing === "possible");
}

function boldPairsOf(markers: readonly BoldMarker[]): BoldPair[] {
  const pairs: BoldPair[] = [];
  let index = 0;
  while (index < markers.length) {
    const opener = markers[index];
    const closer = opener?.canOpen ? closerOf(opener, markers.slice(index + 1)) : undefined;
    if (opener && closer) pairs.push({ opener, closer });
    index = closer ? markers.indexOf(closer) + 1 : index + 1;
  }
  return pairs;
}

export function withoutBoldMarkers(text: string): string {
  let plain = "";
  let position = 0;
  for (const { opener, closer } of boldPairsOf(boldMarkersOf(hideStarsInCode(text)))) {
    const removed = Math.min(opener.length, closer.length);
    plain += text.slice(position, opener.start) + text.slice(opener.start + removed, closer.start);
    position = closer.start + removed;
  }
  return plain + text.slice(position);
}
