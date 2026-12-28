import { splitCriterion } from "@agent-fleet/shared";
import { parseCommand } from "./command-parts.ts";
import { isManualCriterion } from "./handover-gate.ts";

// A criterion one of the repository's gates proves: Agent Fleet runs the gates itself after the
// developer, so it judges these criteria from its own run and asks no agent to prove them. That holds
// only when the proof asks for nothing besides the gate; when it is not certain, the criterion stays
// the developer's.

const BACKTICKED_PATTERN = /`([^`]+)`/g;
const SCRIPT_RUNNER_PATTERN = /(?<![^\s(,;:])(pnpm|npm|yarn) run (?=\S)/g;
const TEST_WORD = "(?:(?:unit)?tests?(?::[\\w:-]+)?|pytest|vitest|jest)";
const TEST_RUN_PATTERN = new RegExp(`(?:^|[\\s/])${TEST_WORD}(?=\\s|$)`);
// "pnpm test", "pnpm exec vitest run": a test runner told nothing about which tests to run.
const BARE_TEST_RUN_PATTERN = new RegExp(`^(?:[a-z]+ (?:exec )?)?${TEST_WORD}(?: (?:--)?run)?$`);
const LINTER_PATTERN = /\b(?:eslint|tsc|prettier|biome|ruff|mypy|lint|typecheck)\b/;
const NO_TESTS_PATTERN = new RegExp(`${LINTER_PATTERN.source}|\\b(?:build|format|fmt|audit)\\b`);
const NEGATION = "(?:not|never|without|don't|không)(?![\\p{L}])[^.;,\\n]{0,30}";
// "all tests of the cart" is a part of the suite; "all tests of the repository" is the suite.
const NARROWED = "\\s+(?:for|of|in|about|under|on|named|matching|của|cho|trong|về|ở|thuộc|liên quan)(?![\\p{L}])(?!\\s+(?:the\\s+|this\\s+|cả\\s+)?(?:repo|repository|project|dự án)(?![\\p{L}]))";
const WHOLE_SUITE = "(?:(?:whole|full|entire)\\s+(?:test\\s+)?suite|all\\s+(?:the\\s+)?tests|toàn bộ\\s+(?:bộ\\s+)?(?:test|kiểm thử)|cả bộ\\s+(?:test|kiểm thử))(?![\\p{L}])";
const WHOLE_SUITE_PATTERN = new RegExp(`(?<![\\p{L}])${WHOLE_SUITE}(?!${NARROWED})`, "iu");
const NEGATED_SUITE_PATTERN = new RegExp(`(?<![\\p{L}])${NEGATION}${WHOLE_SUITE}`, "iu");

// Stands for a gate, or for the whole suite, once it is taken out of a text.
const GATE_MARK = "§";
const NEGATED_GATE_PATTERN = new RegExp(`(?<![\\p{L}])${NEGATION}${GATE_MARK}`, "iu");
const SCRIPT_LABEL_PATTERN = new RegExp(`^\\s*script\\s*:?\\s*(?:(?:that )?runs?|running|chạy|with)?\\s*(?:lệnh|the command)?\\s*:?\\s*(?=${GATE_MARK})`, "iu");
const NO_FAILURE_PATTERN = /(?<![\p{L}\d])(?:(?:no|without|zero|0) (?:any )?(?:errors?|failures?|failed|failing tests?)|không (?:có |còn )?(?:lỗi|(?:ca|test) (?:nào )?(?:hỏng|lỗi|fail))|(?:exit code|mã thoát|exits?(?: with)?(?: code)?) 0|in (?:the |this )?(?:repository|repo|project)|một lần)(?![\p{L}\d])/giu;
const WORD_SEPARATOR_PATTERN = /[\s,;:.()"“”§—–-]+/;
const wordSet = (words: string) => new Set(words.split(" "));
// The only words a proof may hold next to its gates: they say that the gates run and pass. Any other
// word can ask for something more, so the list must stay closed.
const PASSING_WORDS = wordSet(
  "the and then also still is are must all every each its of this on at end once with finish output command commands result results shows showing show that pass passes passed passing green clean ok succeeds succeed successfully success suite test tests unit gate gates run runs running repository repo project agent fleet itself && " +
    "chạy và rồi cũng vẫn là đều phải mọi tất cả các bộ lệnh kiểm chung của này kết quả cho thấy đạt xanh thành công dự án hết ở cuối tự",
);
// The same for a developer's report that it was refused a gate.
const REFUSAL_WORDS = wordSet(
  "permission permissions denied refused rejected blocked forbidden forbids forbid prohibited not allowed may can cannot can't could do don't does was were been be has have by to i me my mine it they them use bash tool rule rules instruction instructions say says because since as only here " +
    "bị từ chối không được phép quyền thiếu vì do theo hướng dẫn chỉ cấm tôi nên",
);

function normalized(command: string): string {
  return command.trim().replace(/\s+/g, " ").replace(SCRIPT_RUNNER_PATTERN, "$1 ");
}

// The commands a gate runs one after the other, each of which must pass for the gate to pass. A
// gate joined any other way can hide a part that failed, and one that changes folder first runs
// its parts somewhere else, so those count only as a whole.
function partsThatMustPass(gate: string): string[] {
  const { parts, isOpaque } = parseCommand(gate);
  const collapse = (text: string) => text.trim().replace(/\s+/g, " ").replace(/ ?&& ?/g, " && ");
  if (isOpaque || collapse(parts.join(" && ")) !== collapse(gate) || parts.some((part) => /^cd\s/.test(part))) return [];
  return parts.map(normalized);
}

function gatesCovering(command: string, gates: readonly string[]): string[] {
  const whole = gates.filter((gate) => normalized(gate) === normalized(command));
  if (whole.length > 0) return whole;
  const { parts, isOpaque } = parseCommand(command);
  if (isOpaque || parts.length === 0) return [];
  const covering = parts.map(normalized).map((part) => gates.filter((gate) => normalized(gate) === part || partsThatMustPass(gate).includes(part)));
  return covering.every((found) => found.length > 0) ? [...new Set(covering.flat())] : [];
}

export function isGateCommand(command: string, gates: readonly string[]): boolean {
  return gatesCovering(command, gates).length > 0;
}

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

interface GateMentions {
  gates: string[];
  // The text with a mark in the place of each gate it names, in backticks or plainly.
  rest: string;
}

function gatesNamedIn(text: string, gates: readonly string[], isAlsoGate: (command: string) => boolean = () => false): GateMentions {
  const found: string[] = [];
  let rest = text.replace(BACKTICKED_PATTERN, (whole, command: string) => {
    const covering = gatesCovering(command, gates);
    found.push(...covering);
    return covering.length > 0 || isAlsoGate(command) ? GATE_MARK : whole;
  });
  rest = rest.replace(SCRIPT_RUNNER_PATTERN, "$1 ");
  for (const gate of [...gates].sort((a, b) => b.length - a.length)) {
    const plain = new RegExp(`(?<![^\\s(,;:])${escapeForPattern(normalized(gate))}(?=[),;:.]*(?:\\s|$))`, "g");
    if (!plain.test(rest)) continue;
    found.push(gate);
    rest = rest.replace(plain, GATE_MARK);
  }
  return { gates: [...new Set(found)], rest };
}

function hasOnlyWords(text: string, ...allowed: ReadonlySet<string>[]): boolean {
  return text.toLowerCase().split(WORD_SEPARATOR_PATTERN).every((word) => word === "" || allowed.some((words) => words.has(word)));
}

// Whether a developer's "Goal: blocked — permission: …" refuses only gates, which it never had to run.
export function refusesOnlyGates(reason: string, gates: readonly string[]): boolean {
  const named = gatesNamedIn(reason.normalize("NFC"), gates);
  return named.gates.length > 0 && hasOnlyWords(named.rest, PASSING_WORDS, REFUSAL_WORDS);
}

function runsTests(command: string): boolean {
  return TEST_RUN_PATTERN.test(command) && !LINTER_PATTERN.test(command);
}

function proofOf(criterion: string): string | null {
  return isManualCriterion(criterion) ? null : splitCriterion(criterion).proof;
}

// The proof asks for the repository's whole test suite, in words.
export function asksForWholeSuite(criterion: string): boolean {
  const proof = proofOf(criterion);
  return proof !== null && WHOLE_SUITE_PATTERN.test(proof) && !NEGATED_SUITE_PATTERN.test(proof);
}

export function hasTestGate(gates: readonly string[]): boolean {
  return gates.some(runsTests);
}

// The gates a criterion's proof asks for, and whether it asks for nothing else.
function gatesAskedBy(criterion: string, gates: readonly string[]): { gates: string[]; isOnlyGates: boolean } {
  const none = { gates: [], isOnlyGates: false };
  const proof = proofOf(criterion);
  if (proof === null) return none;
  const isWholeSuite = asksForWholeSuite(criterion);
  const named = gatesNamedIn(proof, gates, (command) => isWholeSuite && BARE_TEST_RUN_PATTERN.test(normalized(command)));
  const rest = (isWholeSuite ? named.rest.replace(new RegExp(WHOLE_SUITE_PATTERN, "giu"), GATE_MARK) : named.rest).replace(NO_FAILURE_PATTERN, " ");
  if (NEGATED_GATE_PATTERN.test(rest)) return none;
  // A gate named for the whole suite may be the suite itself, unless it is one that runs no test.
  const isSuiteNamed = named.gates.some((gate) => runsTests(gate) || !NO_TESTS_PATTERN.test(gate));
  const testGates = isWholeSuite && !isSuiteNamed ? gates.filter(runsTests) : [];
  const asked = [...new Set([...named.gates, ...testGates])];
  const isSuiteCovered = !isWholeSuite || isSuiteNamed || testGates.length > 0;
  return { gates: asked, isOnlyGates: asked.length > 0 && isSuiteCovered && hasOnlyWords(rest.replace(SCRIPT_LABEL_PATTERN, ""), PASSING_WORDS) };
}

// The gates that prove a criterion, or none when the developer has to prove it.
export function gateCommandsProving(criterion: string, gates: readonly string[]): string[] {
  const asked = gatesAskedBy(criterion, gates);
  return asked.isOnlyGates ? asked.gates : [];
}

// The gates a criterion of the developer's asks for next to other evidence.
export function gatesAskedAlongside(criterion: string, gates: readonly string[]): string[] {
  const asked = gatesAskedBy(criterion, gates);
  return asked.isOnlyGates ? [] : asked.gates;
}
