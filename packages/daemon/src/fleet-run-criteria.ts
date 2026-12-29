import { splitCriterion } from "@agent-fleet/shared";
import { commandParts, parseCommand } from "./command-parts.ts";
import { isManualCriterion } from "./handover-gate.ts";

// A criterion one of the repository's gates proves: Agent Fleet runs the gates itself after the
// developer, so it judges these criteria from its own run and asks no agent to prove them. That holds
// only when the criterion promises nothing but that nothing else breaks or that the tests or gates
// still pass, its proof asks for nothing besides the gate, and the gates of the proof run every check
// the promise names: a gate that passes shows no new behaviour, and nothing about another check. When
// any of these is not certain, the criterion stays the developer's.

const BACKTICKED_PATTERN = /`([^`]+)`/g;
const SCRIPT_RUNNER_PATTERN = /(?<![^\s(,;:])(pnpm|npm|yarn) run (?=\S)/g;
const TEST_RUN_PATTERN = /(?:^|[\s/])(?:(?:unit)?tests?(?::[\w:-]+)?|pytest|vitest|jest|ctest)(?=\s|$)/;
const NODE_TEST_PATTERN = /(?:^|[\s/])node(?:\.exe)?\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*--test(?=\s|$)/;
// "pnpm test", "pnpm exec vitest run": a test runner told nothing about which tests to run. A script
// with a suffix, such as "pnpm test:e2e", is a suite of its own.
const BARE_TEST_RUN_PATTERN = /^(?:[a-z]+ (?:exec )?)?(?:(?:unit)?tests?|pytest|vitest|jest)(?: (?:--)?run)?$/;
const NAMED_SUITE_PATTERN = /(?<![\p{L}\d])(?:unit)?tests?:\w/iu;
const wordSet = (words: string) => new Set(words.split(" "));
// The spellings of a linter and a type checker, as a program or a script. Only the names of what a
// command runs show that it runs no tests: a folder or an option's value can hold any of these words.
const LINT_NAMES = "[a-z]*lint|biome|ruff";
const TYPECHECK_NAMES = "tsc|tsgo|mypy|types?[-:_]?[cC]heck|check[-:_]?[tT]ypes?";
const namePattern = (names: string) => new RegExp(`(?<![A-Za-z0-9])(?:${names})(?![A-Za-z0-9])`);
const LINT_NAME_PATTERN = namePattern(LINT_NAMES);
const TYPECHECK_NAME_PATTERN = namePattern(TYPECHECK_NAMES);
// Python's byte compilers read the files they are given and never run them, tests included.
const CHECKER_NAME_PATTERN = namePattern(`${LINT_NAMES}|${TYPECHECK_NAMES}|prettier|compileall|py_compile`);
const BUILD_NAME_PATTERN = namePattern("build|format|fmt|audit");
const TEST_NAME_PATTERN = namePattern("(?:unit)?tests?|pytest|vitest|jest|ctest");
const JOINED_NAME_PATTERN = namePattern("and");
// Words before the program or script that a command really runs.
const LAUNCHERS = wordSet("pnpm npm yarn bun npx bunx pnpx corepack uv uvx poetry pipenv bundle env cross-env node tsx bash sh python python3 run exec dlx");
// Programs told what to do by their first argument, and those that run every target they are given.
const SUBCOMMAND_PROGRAMS = wordSet("cargo go dotnet deno docker swift nx ng next nuxt vite astro tauri");
const TARGET_PROGRAMS = wordSet("make gmake just task rake gradle gradlew mvn mvnw turbo");
const VALUE_OPTIONS = wordSet("-C --dir --directory --cwd --prefix --filter -F --workspace --package -p -f --file --makefile --config --project --manifest-path --import --require --loader --env-file");
const FLAG_OPTIONS = wordSet("-- -r --recursive -w --workspace-root -s --silent -q --quiet -y --yes --no-install --if-present --parallel --stream -k --keep-going -B -j --locked --offline --frozen --run -m");
// Options and arguments that hold their own value: "CI=1", "--filter=web", "-j4", "4".
const SELF_CONTAINED_PATTERN = /^(?:\w+=|\d+$|-\S*(?:=|\d$))/;
const ASSIGNMENT_PATTERN = /^\w+=/;
// "NODE_ENV=test" names the environment, not what to run.
const ENVIRONMENT_PATTERN = /^\w*ENV=/;
const CHANGE_FOLDER_PATTERN = /^cd\s/;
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

// What a criterion promises, once its number and its "must not break" label are taken off. The label
// can stand before new behaviour, so it says nothing itself.
const OUTCOME_LABEL = "(?:must not break|không (?:được )?làm hỏng)";
const OUTCOME_START_PATTERN = new RegExp(`^\\s*(?:\\d+[.)]\\s*)?(?:${OUTCOME_LABEL}\\s*:)?`, "iu");
const OUTCOME_END_PATTERN = new RegExp(`\\(${OUTCOME_LABEL}\\)[\\s.]*$`, "iu");
// Promises that everything else stays as it is, without naming any behaviour.
const NO_REGRESSION_PHRASES = [
  "nothing else (?:breaks|is broken|changes|is changed|is affected|regresses|stops working)",
  "nothing (?:breaks|is broken|regresses)",
  "(?:no|without)(?: any)?(?: other)? regressions?(?! (?:tests?|suites?))",
  "(?:everything else|(?:(?:all|every|the) )*(?:existing|other|current|remaining) (?:behaviou?rs?|features?|functions?|functionality)) (?:(?:must|should) )?(?:(?:still )?(?:works?|(?:is|are|be|stays?|remains?) (?:unchanged|unaffected|intact|the same))|(?:keeps?|continues?) working)(?: as before)?",
  "không (?:có )?(?:gì|chức năng|tính năng|hành vi|phần)(?: nào)? khác(?: nào)? bị (?:hỏng|ảnh hưởng|thay đổi)",
  "không (?:được )?(?:làm )?(?:hỏng|ảnh hưởng|thay đổi)(?: đến| tới)? (?:gì khác|(?:các |những )?(?:chức năng|tính năng|hành vi|phần) (?:khác|hiện có|hiện tại|còn lại))",
  "(?:(?:mọi|các|những|tất cả|toàn bộ) )*(?:chức năng|tính năng|hành vi|phần) (?:khác|hiện có|hiện tại|còn lại) (?:(?:vẫn|đều|phải) )*(?:(?:chạy|hoạt động)(?: đúng| bình thường)?(?: như (?:cũ|trước))?|như cũ|giữ nguyên|không (?:đổi|thay đổi|bị ảnh hưởng|bị hỏng))",
  "không (?:có |gây )?(?:lỗi )?hồi quy",
];
const NO_REGRESSION_PATTERN = new RegExp(`(?<![\\p{L}\\d])(?:${NO_REGRESSION_PHRASES.join("|")})(?![\\p{L}\\d])`, "giu");
// The tests or gates as a whole; "the test passes" may be about one new test.
const CHECKS_PATTERN = new RegExp(`${GATE_MARK}|(?<![\\p{L}\\d])(?:tests|suites?|gates?|lint|typecheck|(?:repository|repo|project)(?:'s)? checks|(?:mọi|các|những|tất cả) (?:bộ )?(?:test|kiểm thử)|lệnh kiểm chung)(?![\\p{L}\\d])`, "iu");
const PASS_PATTERN = /(?<![\p{L}\d])(?:pass|passes|passed|passing|succeeds?|green|clean|đạt|xanh|thành công)(?![\p{L}\d])/iu;
// The only words a promise may hold next to those. It has no negation and no word that can describe a
// product, so any other promise stays the developer's; it must stay closed.
const OUTCOME_WORDS = wordSet(
  "the and also still is are be stay stays remain remains keep keeps there must should all every each of this its existing current other test tests unit suite suites gate gates check checks repository repository's repo repo's project project's pass passes passed passing green clean succeed succeeds successfully run runs as before lint typecheck " +
    "và cũng vẫn là đều phải mọi tất cả các những toàn bộ lệnh kiểm chung thử của này hiện có tại cũ đạt xanh thành công dự án chạy như trước",
);

// The kinds of check a promise can name, and the commands that run each.
interface CheckKind {
  name: RegExp;
  isRunBy: (command: string) => boolean;
}
const TESTS: CheckKind = { name: /(?<![\p{L}\d])(?:tests?|suites?|kiểm thử)(?![\p{L}\d])/iu, isRunBy: mayRunTests };
const LINT: CheckKind = { name: /(?<![\p{L}\d])lint(?![\p{L}\d])/iu, isRunBy: (command) => mayRunNamed(command, LINT_NAME_PATTERN) };
const TYPECHECK: CheckKind = { name: /(?<![\p{L}\d])typecheck(?![\p{L}\d])/iu, isRunBy: (command) => mayRunNamed(command, TYPECHECK_NAME_PATTERN) };
const CHECK_KINDS = [TESTS, LINT, TYPECHECK];
// "every check", "the gates", "mọi lệnh kiểm chung" name all the checks there are; "the lint check",
// "lệnh kiểm thử" and "the `pnpm lint` gate" name only the one the word stands next to.
const EVERY_CHECK_PATTERN = /(?<![\p{L}\d])(?:gates?|checks?|lệnh|kiểm(?! thử))(?![\p{L}\d])/iu;
const ONE_CHECK = `(?:${GATE_MARK}|lint|typecheck|tests?|suites?|kiểm thử)(?![\\p{L}\\d])`;
const WORD_OF_ONE_CHECK_PATTERN = new RegExp(`(?<=(?<![\\p{L}\\d])${ONE_CHECK} )(?:gates?|checks?)(?![\\p{L}\\d])|(?<![\\p{L}\\d])(?:lệnh(?: kiểm)?|kiểm|gates?) (?=${ONE_CHECK})`, "giu");

function normalized(command: string): string {
  return command.trim().replace(/\s+/g, " ").replace(SCRIPT_RUNNER_PATTERN, "$1 ");
}

// The commands a gate runs one after the other, each of which must pass for the gate to pass. A
// gate joined any other way can hide a part that failed, and one that changes folder first runs
// its parts somewhere else, so those count only as a whole.
function partsThatMustPass(gate: string): string[] {
  const { parts, isOpaque } = parseCommand(gate);
  const collapse = (text: string) => text.trim().replace(/\s+/g, " ").replace(/ ?&& ?/g, " && ");
  if (isOpaque || collapse(parts.join(" && ")) !== collapse(gate) || parts.some((part) => CHANGE_FOLDER_PATTERN.test(part))) return [];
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

const baseName = (word: string) => (word.split(/[\\/]/).at(-1) ?? "").replace(/\.(?:exe|cmd|bat)$/i, "");

// The names in a command's words of what it runs: a program or script, a subcommand, or all targets.
function namesIn(words: readonly string[]): string[] {
  const names = words.map(baseName);
  const start = names.findIndex((name) => !LAUNCHERS.has(name));
  if (start < 0) return [];
  const program = names[start] ?? "";
  const rest = names.slice(start + 1);
  if (TARGET_PROGRAMS.has(program)) return program === "turbo" && rest[0] === "run" ? rest.slice(1) : rest;
  return SUBCOMMAND_PROGRAMS.has(program) ? rest.slice(0, 1) : [program];
}

function takesValue(option: string, previousWord: string | undefined): boolean {
  if (VALUE_OPTIONS.has(option)) return true;
  // "-w" and "-r" are flags of pnpm; "yarn workspace web test" names the workspace without an option.
  return (option === "-w" && previousWord === "npm") || (option === "-r" && previousWord === "node") || (option === "workspace" && previousWord === "yarn");
}

interface CommandWords {
  // The command without its options and their values.
  words: string[];
  // The names of what it runs; none when an unknown option may have taken one of them as its value.
  names: string[];
  // What it is told besides, as the target in "docker build --target test" and "./build.sh test". The
  // folder or package chosen before the name, as in "pnpm --filter test build", is not among them.
  args: string[];
}

function readCommand(command: string): CommandWords {
  const tokens = (command.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((token) => token.replace(/["']/g, ""));
  const words: string[] = [];
  const args: string[] = [];
  let isCertain = true;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const isNamed = namesIn(words).length > 0;
    const isAmongTargets = words.some((word) => TARGET_PROGRAMS.has(baseName(word)));
    if (takesValue(token, words.at(-1))) {
      index += 1;
      if (isNamed) args.push(tokens[index] ?? "");
      continue;
    }
    if (!token.startsWith("-") && !SELF_CONTAINED_PATTERN.test(token)) {
      if (isNamed && !isAmongTargets) args.push(token);
      words.push(token);
      continue;
    }
    if (isNamed || ASSIGNMENT_PATTERN.test(token)) args.push(token);
    if (SELF_CONTAINED_PATTERN.test(token) || FLAG_OPTIONS.has(token)) continue;
    // After the program an option changes no name, except among targets, which can follow it.
    if (isAmongTargets || !isNamed) isCertain = false;
  }
  return { words, names: isCertain ? namesIn(words) : [], args };
}

// "--target=lint,build" names both; "test/Dockerfile" is only a file in a folder.
function isNamedIn(args: readonly string[], pattern: RegExp): boolean {
  return args.filter((arg) => !ENVIRONMENT_PATTERN.test(arg)).some((arg) => arg.split(/[=,]/).some((value) => pattern.test(baseName(value))));
}

// "lint:tests" lints the tests; "lint-and-test" and "build:test" may run them.
function isTestFree(name: string): boolean {
  if (!TEST_NAME_PATTERN.test(name)) return CHECKER_NAME_PATTERN.test(name) || BUILD_NAME_PATTERN.test(name);
  return CHECKER_NAME_PATTERN.test(name) && !JOINED_NAME_PATTERN.test(name);
}

function runsNoTests(command: string): boolean {
  const { names, args } = readCommand(command);
  if (NODE_TEST_PATTERN.test(command) || names.length === 0 || !names.every(isTestFree)) return false;
  // A linter told "test" checks that folder; a build told "test" may run the tests.
  return names.every((name) => CHECKER_NAME_PATTERN.test(name)) || !isNamedIn(args, TEST_NAME_PATTERN);
}

function partRunsTests(command: string): boolean {
  return NODE_TEST_PATTERN.test(command) || (!runsNoTests(command) && TEST_RUN_PATTERN.test(readCommand(command).words.join(" ")));
}

function runsTests(command: string): boolean {
  return commandParts(command).some(partRunsTests);
}

// One command of a gate. One of an unknown kind, such as "make check", may run tests too.
function mayRunTests(command: string): boolean {
  return partRunsTests(command) || !(runsNoTests(command) || CHANGE_FOLDER_PATTERN.test(command));
}

// When what a command runs is not known, such as "nx run-many --target=lint", any part of it may name
// it: a second linter that is missed would let the first one alone prove "lint is clean".
function mayRunNamed(command: string, pattern: RegExp): boolean {
  if (NODE_TEST_PATTERN.test(command)) return false;
  const { names, args } = readCommand(command);
  const isKnown = names.some((name) => isTestFree(name) || TEST_NAME_PATTERN.test(name));
  return isKnown ? names.some((name) => pattern.test(name)) || isNamedIn(args, pattern) : pattern.test(command);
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

// What the criterion promises besides that nothing else breaks.
function promiseOf(criterion: string): { withoutPhrases: string; hasPhrase: boolean } {
  const outcome = splitCriterion(criterion).outcome.normalize("NFC").replaceAll("’", "'").replace(OUTCOME_START_PATTERN, "").replace(OUTCOME_END_PATTERN, "").replace(/\s+/g, " ");
  const withoutPhrases = outcome.replace(NO_REGRESSION_PATTERN, ", ");
  return { withoutPhrases, hasPhrase: withoutPhrases !== outcome };
}

// The criterion promises only that nothing else breaks, or that the tests or gates still pass.
function promisesOnlyNoRegression(criterion: string, gates: readonly string[]): boolean {
  const { withoutPhrases, hasPhrase } = promiseOf(criterion);
  const rest = gatesNamedIn(withoutPhrases, gates).rest.replace(new RegExp(WHOLE_SUITE_PATTERN, "giu"), GATE_MARK).replace(NO_FAILURE_PATTERN, " ");
  const isPromised = hasPhrase || (CHECKS_PATTERN.test(rest) && PASS_PATTERN.test(rest));
  return isPromised && hasOnlyWords(rest, OUTCOME_WORDS);
}

interface NamedChecks {
  gates: string[];
  isEveryCheck: boolean;
  kinds: CheckKind[];
}

// The checks a promise names. Read before "no failing tests" is taken out, which names the tests too.
function checksNamedIn(criterion: string, gates: readonly string[]): NamedChecks {
  const named = gatesNamedIn(promiseOf(criterion).withoutPhrases, gates);
  return {
    gates: named.gates,
    isEveryCheck: EVERY_CHECK_PATTERN.test(named.rest.replace(WORD_OF_ONE_CHECK_PATTERN, "")),
    kinds: CHECK_KINDS.filter(({ name }) => name.test(named.rest)),
  };
}

// The commands that must pass for a gate to pass, or the gate itself when it counts only as a whole.
function checksRunBy(gate: string): string[] {
  const parts = partsThatMustPass(gate);
  return parts.length > 0 ? parts : [normalized(gate)];
}

function checksOfKind(kind: CheckKind, gates: readonly string[]): string[] {
  return gates.flatMap(checksRunBy).filter((check) => commandParts(check).some(kind.isRunBy));
}

// The gates a proof asks for run every check that the criterion names.
function coversNamedChecks(criterion: string, asked: readonly string[], gates: readonly string[]): boolean {
  const covered = new Set(asked.flatMap(checksRunBy));
  const areCovered = (checks: readonly string[]) => checks.every((check) => covered.has(check));
  const named = checksNamedIn(criterion, gates);
  if (!areCovered(named.gates.flatMap(checksRunBy))) return false;
  if (named.isEveryCheck && !areCovered(gates.flatMap(checksRunBy))) return false;
  return named.kinds.every((kind) => {
    const checks = checksOfKind(kind, gates);
    return checks.length > 0 && areCovered(checks);
  });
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
  const isSuiteNamed = named.gates.some((gate) => commandParts(gate).some(mayRunTests));
  // Next to another suite's script, the words "the whole suite" are about that suite.
  const testGates = isWholeSuite && !isSuiteNamed && !NAMED_SUITE_PATTERN.test(rest) ? gates.filter(runsTests) : [];
  const asked = [...new Set([...named.gates, ...testGates])];
  const isSuiteCovered = !isWholeSuite || isSuiteNamed || testGates.length > 0;
  return { gates: asked, isOnlyGates: asked.length > 0 && isSuiteCovered && hasOnlyWords(rest.replace(SCRIPT_LABEL_PATTERN, ""), PASSING_WORDS) };
}

// The gates that prove a criterion, or none when the developer has to prove it.
export function gateCommandsProving(criterion: string, gates: readonly string[]): string[] {
  const asked = gatesAskedBy(criterion, gates);
  return asked.isOnlyGates && promisesOnlyNoRegression(criterion, gates) && coversNamedChecks(criterion, asked.gates, gates) ? asked.gates : [];
}

// Whether a repository with these gates has one that the criterion names and its proof does not
// cover there. The gates of another repository then cannot prove the criterion either.
export function leavesNamedCheckUncovered(criterion: string, gates: readonly string[]): boolean {
  const named = checksNamedIn(criterion, gates);
  const hasNamedCheck = named.gates.length > 0 || (named.isEveryCheck && gates.length > 0) || named.kinds.some((kind) => checksOfKind(kind, gates).length > 0);
  return hasNamedCheck && gateCommandsProving(criterion, gates).length === 0;
}

// The gates a criterion of the developer's asks for, next to other evidence or to a promise that no
// gate shows.
export function gatesAskedAlongside(criterion: string, gates: readonly string[]): string[] {
  return gateCommandsProving(criterion, gates).length > 0 ? [] : gatesAskedBy(criterion, gates).gates;
}
