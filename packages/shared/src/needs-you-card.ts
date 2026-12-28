import type { TaskCardKind, TaskCardNote } from "./domain.ts";
import { namesFile, withoutFileNames, withShortFileNames } from "./task-summary.ts";

export interface CardSentences {
  what: string;
  todo: string;
}

export const MAX_CARD_NOTE_ITEMS = 50;
export const MAX_CARD_NOTE_ITEM_LENGTH = 2_000;
export const MAX_CARD_LINES = 3;

const SENTENCE_BREAK_PATTERN = /[.!?…]\s+\S/u;
const LINK_PATTERN = /\bhttps?:\/\//i;
const MARKUP_PATTERN = /`|\*\*/;
const SLASHED_PATTERN = /\\|(?:^|[^\p{L}\p{N}])\/[\p{L}\p{N}_.]|[\p{L}\p{N}_.@~-]+(?:\/[\p{L}\p{N}_.@~-]+)+/gu;
const SLASHED_WORDS_PATTERN = /^(?:\d+|[A-Z]{2,5})(?:\/(?:\d+|[A-Z]{2,5}))+$/;
const UUID_SOURCE = String.raw`[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}`;
const ID_SOURCE = String.raw`\b(?:${UUID_SOURCE}|(?=\d*[a-f])[0-9a-f]{8,}|(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7})\b`;
const ID_PATTERN = new RegExp(ID_SOURCE, "i");
const EVERY_ID_PATTERN = new RegExp(ID_SOURCE, "gi");
const LISTED_ID_SOURCE = String.raw`${UUID_SOURCE}|(?=\d*[a-f])[0-9a-f]{8}`;
const ID_JOINER_SOURCE = String.raw`\s*(?:[,;]\s*(?:&|và|and)?|&|và|and|/|\+)\s*`;
const quotedSource = (source: string): string => String.raw`[\x60"'(]?\b(?:${source})\b[\x60"')]?`;
const joinedIdsSource = (first: string, next: string): string => `${quotedSource(first)}(?:${ID_JOINER_SOURCE}${quotedSource(next)})*`;
const TASK_MENTION_PATTERN = new RegExp(String.raw`\btasks?(?:\s+id)?\s*[:#]?\s*(?:${joinedIdsSource(UUID_SOURCE, UUID_SOURCE)}|${joinedIdsSource(ID_SOURCE, LISTED_ID_SOURCE)})`, "gi");
const VIETNAMESE_LETTER_PATTERN = /[\u0300\u0301\u0302\u0303\u0306\u0309\u031b\u0323đĐ]/u;
const ENGLISH_WORDS: ReadonlySet<string> = new Set(["the", "is", "are", "was", "has", "have", "of", "and", "or", "with", "for", "your", "yourself", "you", "this", "that", "then", "not", "no", "by", "before", "after", "from", "it", "its", "must", "should"]);
const MAX_ENGLISH_WORDS = 1;

const CARD_LINE_WIDTH = 160;
const TODO_MARK = "→";
const WIDEST_LETTER = 12;
const LETTER_WIDTHS = new Map(
  (
    [
      [".,:;", 2.6],
      ["'", 2.8],
      ["ijl", 3],
      ["I", 3.2],
      [" ", 3.3],
      ["!", 3.5],
      ["()", 3.7],
      ["f", 3.8],
      ["t", 4.1],
      ["r", 4.2],
      ["J", 4.3],
      ["“”", 4.6],
      ["/", 4.7],
      ["-", 4.8],
      ["_", 5],
      ["s", 5.1],
      ["?", 5.4],
      ["z", 5.5],
      ["cx", 5.6],
      ["L", 5.7],
      ["v", 5.8],
      ["yF", 5.9],
      ["k", 6],
      ["E", 6.1],
      ["a", 6.2],
      ["eT", 6.3],
      ["S", 6.4],
      ["0123456789", 6.5],
      ["Y", 6.7],
      ["hnP", 6.8],
      ["BZ", 6.9],
      ["K", 7],
      ["bdgpquX#", 7.1],
      ["oR", 7.2],
      ["CV", 7.5],
      ["A", 7.8],
      ["G+", 8.3],
      ["DU", 8.5],
      ["H", 8.6],
      ["w", 8.7],
      ["…", 8.8],
      ["N", 9],
      ["Q", 9.1],
      ["O", 9.2],
      ["%", 9.9],
      ["m→", 10.4],
      ["M", 10.8],
      ["W", 11.3],
    ] as const
  ).flatMap(([letters, width]) => [...letters].map((letter) => [letter, width] as const)),
);
const COMBINING_MARK_PATTERN = /\p{M}/gu;

const TITLE_LINK_PATTERN = /\bhttps?:\/\/[^\s)>]+/gi;
const TITLE_PATH_PATTERN = /(?<![\p{L}\p{N}_.@~:/\\-])(?:[A-Za-z]:|~|\.{1,2})?(?:[\\/][\w.@-]+)+[\\/]?|(?<![\p{L}\p{N}_.@~:/\\-])[\w.@-]+(?:[\\/][\w.@-]+)+[\\/]?(?![\p{L}\p{N}])/gu;
const CODE_FOLDER_PATTERN = /^(?:src|packages|scripts|docs|tests?|apps?|lib|dist|public|config|deploy|feat|fix)[\\/]|[\\/](?:src|packages)[\\/]/;
const DEEP_CODE_FOLDER_PATTERN = /^(?:components|hooks|utils|node_modules)(?:[\\/][\w.@-]+){2,}/;
const HIDDEN_FOLDER_PATTERN = /^\.(?:git|github|gitlab|husky|circleci|devcontainer|vscode|idea|claude|cursor|codex|agents|config|cache|local|ssh|aws|azure|docker|kube|npm|yarn|next|nuxt|expo|storybook|gradle|venv|terraform|vercel|netlify|turbo|changeset)[\\/]/;
const ROOTED_PATH_PATTERN = /^(?:[A-Za-z]:|~|\.{1,2})?[\\/]/;
const HIDDEN_LINK_TEXT = "(link)";
const HIDDEN_PATH_TEXT = "(thư mục)";
const EMPTY_BRACKETS_PATTERN = /\(\s*\)|\[\s*\]/g;

const PATH_PATTERN = /(?:[\p{L}\p{N}_.@~-]+[\\/])+[\p{L}\p{N}_.@~-]+/gu;
const WORD_PATTERN = /[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*[+#%]*|\.env(?:\.[a-z]+)*/gu;
const SPACED_PERCENT_PATTERN = /(?<=\d)\s+%/g;
const MISPLACED_TONE_PATTERN = /([ou])([\u0300\u0301\u0303\u0309\u0323])([aey])/g;
const CAPITAL_NAME_PATTERN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Z]{2,}[0-9]*\b/g;
const NUMBER_PATTERN = /\d+(?:[.,:]\d+)*/g;

function cutAtWord(text: string): string {
  if (text.length <= MAX_CARD_NOTE_ITEM_LENGTH) return text;
  const cut = text.slice(0, MAX_CARD_NOTE_ITEM_LENGTH);
  return cut.slice(0, Math.max(cut.search(/\s\S*$/), 0));
}

export function cardNoteOf(kind: TaskCardKind, items: readonly string[]): TaskCardNote | null {
  const kept = items.map((item) => cutAtWord(item.trim())).filter(Boolean).slice(0, MAX_CARD_NOTE_ITEMS);
  return kept.length > 0 ? { kind, items: kept } : null;
}

export function isSameCardNote(left: TaskCardNote, right: TaskCardNote): boolean {
  return left.kind === right.kind && left.items.length === right.items.length && left.items.every((item, index) => item === right.items[index]);
}

export function setupCountText(count: number): string {
  return `Có ${count} việc cần bạn làm trước khi merge.`;
}

function hasPath(text: string): boolean {
  return namesFile(text) || [...text.matchAll(SLASHED_PATTERN)].some(([match]) => !SLASHED_WORDS_PATTERN.test(match));
}

function readsAsEnglish(sentence: string): boolean {
  if (!VIETNAMESE_LETTER_PATTERN.test(sentence.normalize("NFD"))) return true;
  const words = new Set(sentence.toLowerCase().match(/[\p{L}]+/gu) ?? []);
  return [...words].filter((word) => ENGLISH_WORDS.has(word)).length > MAX_ENGLISH_WORDS;
}

function widthOf(text: string): number {
  const letters = text.normalize("NFD").replaceAll(COMBINING_MARK_PATTERN, "").replaceAll("đ", "d").replaceAll("Đ", "D");
  return [...letters].reduce((total, letter) => total + (LETTER_WIDTHS.get(letter) ?? WIDEST_LETTER), 0);
}

export function cardLinesOf({ what, todo }: CardSentences): number {
  let lines = 1;
  let used = 0;
  for (const width of `${what} ${TODO_MARK} ${todo}`.split(/\s+/).map(widthOf)) {
    const isFirstOnLine = used === 0;
    const wanted = isFirstOnLine ? width : used + widthOf(" ") + width;
    if (wanted <= CARD_LINE_WIDTH) {
      used = wanted;
      continue;
    }
    lines += Math.ceil(width / CARD_LINE_WIDTH) - Number(isFirstOnLine);
    used = width % CARD_LINE_WIDTH;
  }
  return lines;
}

export function cardTextProblemOf({ what, todo }: CardSentences): string | null {
  const sentences = [what, todo];
  const text = sentences.join(" ");
  if (sentences.some((sentence) => !sentence.trim())) return "one of the two sentences is empty";
  if (sentences.some((sentence) => /[\r\n]/.test(sentence) || SENTENCE_BREAK_PATTERN.test(sentence.trim()))) return "each part must be one sentence";
  if (LINK_PATTERN.test(text)) return "it holds a link";
  if (MARKUP_PATTERN.test(text)) return "it holds a backtick or **";
  if (ID_PATTERN.test(text)) return "it holds an id";
  if (hasPath(text)) return "it names a file or a folder";
  if (sentences.some(readsAsEnglish)) return "both sentences must be Vietnamese with full diacritics";
  const lines = cardLinesOf({ what, todo });
  return lines > MAX_CARD_LINES ? `the two sentences take ${lines} lines on the card and only ${MAX_CARD_LINES} fit` : null;
}

export function isCardText(sentences: CardSentences): boolean {
  return cardTextProblemOf(sentences) === null;
}

function isFolderPath(match: string): boolean {
  return match.includes("\\") || [ROOTED_PATH_PATTERN, HIDDEN_FOLDER_PATTERN, CODE_FOLDER_PATTERN, DEEP_CODE_FOLDER_PATTERN].some((pattern) => pattern.test(match));
}

export function cardTitleOf(title: string): string {
  const withoutPaths = withoutFileNames(title.replaceAll(TITLE_LINK_PATTERN, HIDDEN_LINK_TEXT)).replaceAll(TITLE_PATH_PATTERN, (match) => (isFolderPath(match) && !SLASHED_WORDS_PATTERN.test(match) ? HIDDEN_PATH_TEXT : match));
  const plain = withoutPaths.replaceAll(EVERY_ID_PATTERN, "").replaceAll("**", "").replaceAll("`", "").replaceAll(EMPTY_BRACKETS_PATTERN, "").replaceAll(/\s+/g, " ").trim();
  return plain || title;
}

interface WorkWords {
  words: readonly string[];
  identifiers: ReadonlySet<string>;
  paths: readonly string[];
}

function normalizedWord(word: string): string {
  return word.toLowerCase().normalize("NFD").replace(MISPLACED_TONE_PATTERN, "$1$3$2").normalize("NFC");
}

const normalizedSet = (words: string): ReadonlySet<string> => new Set(words.split(" ").map(normalizedWord));
const FILLER_WORDS = normalizedSet("vào của cho trên ở tại trong và với để một các hãy cần bạn the a an to in into on of");
const ADDING_WORDS = normalizedSet("thêm điền đặt nhập add set");
const NEGATIONS = normalizedSet("không chưa đừng chớ not never don't");
const ADDING = "thêm";
const LABELS = ["khoá", "biến", "file", "tệp", "key", "giá trị"].map(normalizedWord).join("|");
const LABEL_OF_NAME_PATTERN = new RegExp(String.raw`(?<=^| )(?:(?:${LABELS}) )+(?=\S*[_.])|(?<=[_.]\S*) (?:${LABELS})(?= |$)`, "gu");

function workWordsOf(todo: string): WorkWords {
  const text = todo.normalize("NFC").replaceAll("**", "").replaceAll(TASK_MENTION_PATTERN, "").replaceAll(SPACED_PERCENT_PATTERN, "%");
  const spoken = (withShortFileNames(text).match(WORD_PATTERN) ?? []).map(normalizedWord);
  const words = spoken
    .join(" ")
    .replaceAll(LABEL_OF_NAME_PATTERN, "")
    .split(" ")
    .filter((word) => word && !FILLER_WORDS.has(word))
    .map((word) => (ADDING_WORDS.has(word) ? ADDING : word));
  return {
    words,
    identifiers: new Set([...(text.match(CAPITAL_NAME_PATTERN) ?? []), ...(text.match(NUMBER_PATTERN) ?? []), ...spoken.filter((word) => NEGATIONS.has(word))]),
    paths: (text.match(PATH_PATTERN) ?? []).map((path) => path.replaceAll("\\", "/").toLowerCase()),
  };
}

function isSubset(part: ReadonlySet<string>, whole: ReadonlySet<string>): boolean {
  return [...part].every((entry) => whole.has(entry));
}

function doPathsConflict(left: readonly string[], right: readonly string[]): boolean {
  if (left.length === 0 || right.length === 0) return false;
  return !left.some((one) => right.some((other) => one.endsWith(other) || other.endsWith(one)));
}

function isSameWork(left: WorkWords, right: WorkWords): boolean {
  if (left.identifiers.size !== right.identifiers.size || !isSubset(left.identifiers, right.identifiers)) return false;
  if (doPathsConflict(left.paths, right.paths)) return false;
  return left.words.length > 0 && left.words.length === right.words.length && left.words.every((word, index) => word === right.words[index]);
}

export function groupSetupTodos(todos: readonly string[]): number[][] {
  const works = todos.map(workWordsOf);
  const groups: number[][] = [];
  works.forEach((work, index) => {
    const group = groups.find((members) =>
      members.every((member) => {
        const known = works[member];
        return known !== undefined && (todos[member] === todos[index] || isSameWork(known, work));
      }),
    );
    if (group) group.push(index);
    else groups.push([index]);
  });
  return groups;
}

export function readCardGroups(groups: readonly (readonly number[])[], itemCount: number): number[][] | null {
  const numbers = groups.flat();
  const isEachOnce = numbers.length === itemCount && new Set(numbers).size === itemCount && numbers.every((number) => Number.isInteger(number) && number >= 1 && number <= itemCount);
  if (!isEachOnce) return null;
  return groups
    .filter((group) => group.length > 0)
    .map((group) => group.map((number) => number - 1).sort((left, right) => left - right))
    .sort(([left = 0], [right = 0]) => left - right);
}
