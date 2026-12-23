// Changes a person must see before a task's pull request merges, because they can make checks pass
// without making the product work: existing tests, snapshots, fixtures or CI changed or deleted, or
// a mock, fake or stub added outside the tests. They are not wrong in themselves; a task may have to
// change a test whose behaviour it changes. They only keep the pull request from merging on its own.

const TEST_PATH = /(^|\/)(__tests__|tests?|spec|specs|__snapshots__|fixtures?|testdata|e2e)\/|\.(test|spec)\.[a-z0-9]+$|\.snap$/i;
const CI_PATH = /^\.github\/workflows\/|^\.gitlab-ci\.yml$|^azure-pipelines\.yml$|(^|\/)(jest|vitest|playwright|karma|cypress)\.config\.[a-z]+$|(^|\/)(pytest\.ini|tox\.ini|conftest\.py|\.coveragerc)$/i;
const FAKE_PATH = /(^|\/)(__mocks__|mocks?|fakes?|stubs?)\/|(^|\/)[^/]*(mock|fake|stub)[^/]*\.[a-z0-9]+$/i;
const BLOCK_PATTERN = /^diff --git a\/(.+?) b\/(.+)$/gm;

interface FileChange {
  path: string;
  kind: "added" | "deleted" | "modified";
}

export function fileChangesOf(diff: string): FileChange[] {
  const starts = [...diff.matchAll(BLOCK_PATTERN)];
  return starts.map((match, index) => {
    const block = diff.slice(match.index, starts[index + 1]?.index ?? diff.length);
    const kind = /^new file mode/m.test(block) ? "added" : /^deleted file mode/m.test(block) ? "deleted" : "modified";
    return { path: kind === "deleted" ? (match[1] ?? "") : (match[2] ?? ""), kind };
  });
}

// measuring: the files the task's acceptance commands name. Changing one may be the task itself (the
// command runs the product) or a way to pass without doing it, so a person looks.
export function suspectChangesOf(diff: string, repository: string, measuring: readonly string[] = []): string[] {
  const measured = new Set(measuring.map((file) => file.replace(/^\.\//, "")));
  const lines: string[] = [];
  for (const change of fileChangesOf(diff)) {
    const where = `${repository}: \`${change.path}\``;
    if (change.kind !== "added" && CI_PATH.test(change.path)) lines.push(`${where} (CI or test config ${change.kind === "deleted" ? "deleted" : "changed"})`);
    else if (change.kind !== "added" && TEST_PATH.test(change.path)) lines.push(`${where} (existing test ${change.kind === "deleted" ? "deleted" : "changed"})`);
    else if (change.kind !== "added" && measured.has(change.path)) lines.push(`${where} (run by the task's acceptance command, and ${change.kind === "deleted" ? "deleted" : "changed"} by the developer)`);
    else if (change.kind === "added" && FAKE_PATH.test(change.path) && !TEST_PATH.test(change.path)) lines.push(`${where} (mock, fake or stub added outside the tests)`);
  }
  return lines;
}
