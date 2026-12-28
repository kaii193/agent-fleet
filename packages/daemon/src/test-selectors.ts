import { parseCommand } from "./command-parts.ts";

// Which test files a command picks. A runner takes more than a full path: part of a name
// ("vitest run cart"), a path with no extension, a path with a line, a pattern or a glob.

// The rest is the command another shell runs: bash -c "…".
const SHELL_PATTERN = /^(?:bash|sh|zsh|cmd|pwsh|powershell)(?:\.exe)?(?:\s+[-/]\w+)*\s+(["']?)(.*)\1$/is;
// What may stand before the command itself.
const WRAPPER_PATTERN = /^(?:(?:[A-Za-z_]\w*=\S*|env|cross-env|corepack|time|timeout\s+\S+)\s+)+/;
const ASSIGNMENT_PATTERN = /^[A-Za-z_]\w*=/;
// Where a package manager runs the command says nothing about the file: "pnpm --filter web test cart".
const PACKAGE_MANAGER_PATTERN = /^(?:pnpm|pnpx|npm|npx|yarn|bun|bunx)(?:\s+(?:--filter|-F|-C|--dir|--prefix|workspace)(?:=|\s+)\S+|\s+-\S+|\s+(?:run|run-script|exec|dlx|x)(?=\s))*\s+/;
const NX_PROJECT_PATTERN = /^nx\s+(?:(?:run|run-many|affected)(?:\s+[^-\s]\S*)?|[^-\s]\S*(?:\s+[^-\s]\S*)?)/;
const RUNNER_PATTERN = /(?:^|\/)(?:vitest|jest|playwright|mocha|ava|cypress|karma|pytest|unittest|phpunit|rspec)(?:\.\w+)?$/i;
// These run a file with its own arguments, so they run tests only when told to ("node --test").
const INTERPRETER_PATTERN = /^(?:node|tsx|ts-node|python\d*|py)(?:\.exe)?$/i;
const TEST_SCRIPT_PATTERN = /(?:^|[:_-])(?:tests?|e2e|specs?)(?:$|[:_-])/i;
const RUNNER_ACTION_PATTERN = /^(?:run|watch|test|related|bench)$/i;
// Flags whose value is no test file, or a file to leave out.
const OTHER_VALUE_FLAG_PATTERN = /^--?(?:c|config|reporter|projects?|selectProjects|workspace|pool|environment|browser|shard|exclude|\w*ignore\w*)$/i;
const LINE_NUMBER_PATTERN = /^\d+$/;
const PATTERN_SYNTAX = /[*?{}(),|^$[\]+:]/;
// "pnpm test:unit" is a suite, not a file.
const TEST_KIND_PATTERN = /^(?:e2e|unit|integration)$/i;
// Words in the name of every test file, so they pick none.
const COMMON_NAME_PART = /^(?:tests?|specs?|[cm]?[jt]sx?|py|go|rb|php|java|kt|cs|rs|snap)$/i;

function wordsOf(text: string): string[] {
  return (text.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((word) => word.replace(/["']/g, ""));
}

function withoutFlags(words: readonly string[]): string[] {
  return words.flatMap((word, index) => {
    const [flag = "", ...value] = word.split("=");
    if (word.startsWith("-")) return value.length > 0 && !OTHER_VALUE_FLAG_PATTERN.test(flag) ? [value.join("=")] : [];
    return OTHER_VALUE_FLAG_PATTERN.test(words[index - 1] ?? "") || ASSIGNMENT_PATTERN.test(word) ? [] : [word];
  });
}

function argumentsOf(part: string): string[] {
  const command = part.replace(WRAPPER_PATTERN, "").replace(PACKAGE_MANAGER_PATTERN, "").replace(NX_PROJECT_PATTERN, (target) => (/test|e2e|spec/i.test(target) ? "nx test" : "nx"));
  const words = withoutFlags(wordsOf(command));
  const runner = words.findIndex((word) => RUNNER_PATTERN.test(word));
  if (runner === -1 && !(INTERPRETER_PATTERN.test(words[0] ?? "") ? /\s--test(?:\s|$)/.test(command) : words.slice(0, 3).some((word) => TEST_SCRIPT_PATTERN.test(word)))) return [];
  const [action = "", ...rest] = words.slice(runner === -1 ? 1 : runner + 1);
  // A script may name its test itself: "pnpm test:cart".
  const inScriptName = runner === -1 ? (words[0] ?? "").split(":").slice(1).filter((piece) => !TEST_KIND_PATTERN.test(piece)) : [];
  return [...inScriptName, ...(RUNNER_ACTION_PATTERN.test(action) ? rest : [action, ...rest])];
}

function picksByName(text: string): boolean {
  if (LINE_NUMBER_PATTERN.test(text)) return false;
  const name = text.split("/").at(-1) ?? "";
  return name.split(/[^\p{L}\p{N}]+/u).some((piece) => piece !== "" && !COMMON_NAME_PART.test(piece));
}

// The parts of paths a command picks its tests with. A whole suite or a folder gives none.
export function testNamesIn(command: string): string[] {
  return parseCommand(command).parts.flatMap((part) => {
    const inner = SHELL_PATTERN.exec(part)?.[2];
    if (inner) return testNamesIn(inner);
    return argumentsOf(part)
      .flatMap((word) => word.replaceAll("\\.", ".").replaceAll("\\", "/").replace(/^(?:\.\.?\/)+/, "").split(PATTERN_SYNTAX))
      .filter(picksByName);
  });
}

// True when a name reaches the file's own name, not only its folder. Runners ignore upper case or
// not; ignoring it only makes more files wait for a person.
export function isPickedBy(path: string, names: readonly string[]): boolean {
  const whole = `/${path.toLowerCase()}`;
  const start = whole.lastIndexOf("/") + 1;
  return names.map((name) => name.toLowerCase()).some((name) => whole.lastIndexOf(name) + name.length > start && whole.includes(name));
}
