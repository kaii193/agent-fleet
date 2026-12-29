// Changes a person must see before a task's pull request merges, because they can make checks pass
// without making the product work: existing tests, snapshots, fixtures or CI changed or deleted, or
// a mock, fake or stub added outside the tests. They are not wrong in themselves; a task may have to
// change a test whose behaviour it changes. They only keep the pull request from merging on its own.

import { isConftest, isTestFile } from "@agent-fleet/shared";
import { isPickedBy } from "./test-selectors.ts";

// Everything in a test folder, not only tests: isTestFile says which of these files is a test.
const TEST_PATH = /(^|\/)(__tests__|tests?|spec|specs|__snapshots__|fixtures?|testdata|e2e)\/|\.(test|spec)\.[a-z0-9]+$|\.snap$/i;
const CI_PATH = /^\.github\/(workflows|actions)\/|^\.gitlab-ci\.yml$|^azure-pipelines\.yml$|(^|\/)(jest|vitest|playwright|karma|cypress)[\w.-]*\.config\.[a-z]+$|(^|\/)(jest[\w.-]*\.json|vitest\.workspace\.[a-z]+|\.mocharc(\.[a-z]+)?)$|(^|\/)(pytest\.ini|tox\.ini|conftest\.py|\.coveragerc)$/i;
const FAKE_PATH = /(^|\/)(__mocks__|mocks?|fakes?|stubs?)\/|(^|\/)[^/]*(mock|fake|stub)[^/]*\.[a-z0-9]+$/i;
const BLOCK_PATTERN = /^diff --git a\/(.+?) b\/(.+)$/gm;

interface FileChange {
  path: string;
  kind: "added" | "deleted" | "modified";
  renamedFrom?: string;
}

type WatchedKind = "config" | "test" | "support";

function watchedKindOf(path: string): WatchedKind | null {
  if (CI_PATH.test(path)) return "config";
  if (isTestFile(path)) return "test";
  return TEST_PATH.test(path) ? "support" : null;
}

export function fileChangesOf(diff: string): FileChange[] {
  const starts = [...diff.matchAll(BLOCK_PATTERN)];
  return starts.map((match, index) => {
    const block = diff.slice(match.index, starts[index + 1]?.index ?? diff.length);
    const kind = /^new file mode/m.test(block) ? "added" : /^deleted file mode/m.test(block) ? "deleted" : "modified";
    const renamedFrom = /^rename from (.+)$/m.exec(block)?.[1];
    return { path: kind === "deleted" ? (match[1] ?? "") : (match[2] ?? ""), kind, ...(renamedFrom ? { renamedFrom } : {}) };
  });
}

function isInTests(path: string): boolean {
  return TEST_PATH.test(path) || isTestFile(path);
}

// A command run inside a package names its files from that package's folder, not from the root.
export function isMeasured(path: string, measuring: readonly string[]): boolean {
  return measuring.map((file) => file.replace(/^(?:\.\.?\/)+/, "")).some((file) => file !== "" && (path === file || path.endsWith(`/${file}`)));
}

// The acceptance commands run it: they name the file, or it is a test they pick by part of its name.
export function isRunByAcceptance(path: string, measuring: readonly string[]): boolean {
  return isMeasured(path, measuring) || (isInTests(path) && isPickedBy(path, measuring));
}

// What a runner finds a test by: its folder, and its name apart from the word that says what it tests.
function whereRunnersLook(path: string): string {
  const [, folder = "", name = ""] = /^(.*\/)?([^/]*)$/.exec(path) ?? [];
  return JSON.stringify([folder, name.slice(name.indexOf(".")), /^test_/i.test(name), /_(test|spec)\./i.test(name)]);
}

function isMovedAwayFromChecks(from: string, to: string): boolean {
  const kind = watchedKindOf(from);
  if (kind === null) return false;
  // An agent may confirm a changed test or conftest.py, so a move that takes one away must not read as a change.
  const isPlaceKept = kind === "test" || isConftest(from) || isConftest(to);
  return kind !== watchedKindOf(to) || (isPlaceKept && whereRunnersLook(from) !== whereRunnersLook(to));
}

// A file moved to where no test runner or CI finds it is gone from the checks, like a deleted one.
function asDeletedWhenMovedAway(change: FileChange, measuring: readonly string[]): FileChange[] {
  const { path, renamedFrom } = change;
  if (!renamedFrom) return [change];
  const isMovedAway = isMovedAwayFromChecks(renamedFrom, path) || (isRunByAcceptance(renamedFrom, measuring) && !isRunByAcceptance(path, measuring));
  return isMovedAway ? [{ path: renamedFrom, kind: "deleted" }, { path, kind: "added" }] : [change];
}

function describeChange({ path, kind }: FileChange, measuring: readonly string[]): string | null {
  if (kind === "added") return FAKE_PATH.test(path) && !isInTests(path) ? "mock, fake or stub added outside the tests" : null;
  const verb = kind === "deleted" ? "deleted" : "changed";
  const watched = watchedKindOf(path);
  const isChangedConftest = isConftest(path) && verb === "changed";
  if (watched === "config" && !isChangedConftest) return `CI or test config ${verb}`;
  if (isRunByAcceptance(path, measuring)) return `run by the task's acceptance command, and ${verb} by the developer`;
  if (isChangedConftest) return "CI or test config changed";
  if (watched === "support" && verb === "changed") return "test support file changed";
  return watched ? `existing test ${verb}` : null;
}

// measuring: what the task's acceptance commands name (filesNamedIn). Changing one may be the task itself (the
// command runs the product) or a way to pass without doing it, so a person looks.
export function suspectChangesOf(diff: string, repository: string, measuring: readonly string[] = []): string[] {
  return fileChangesOf(diff)
    .flatMap((file) => asDeletedWhenMovedAway(file, measuring))
    .flatMap((change) => {
      const description = describeChange(change, measuring);
      return description ? [`${repository}: \`${change.path}\` (${description})`] : [];
    });
}
