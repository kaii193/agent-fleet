import type { PullRequestRules } from "@agent-fleet/shared";

export interface PullRequestMetadata {
  title: string;
  branch: string;
  body: string;
  changedFiles: readonly string[];
}

// A pattern is either plain ("^feat/.+", matched case-sensitively) or written with slashes and
// flags ("/closes?\\s+#\\d+/i"), the way the repository's own workflow file writes it.
export function patternOf(text: string): RegExp {
  const slashed = /^\/(.+)\/([a-z]*)$/s.exec(text);
  return slashed ? new RegExp(slashed[1] ?? "", slashed[2]) : new RegExp(text);
}

// Checks the repository runs on a pull request's metadata (title, branch, description, protected
// files), run before the branch is pushed, so a pull request Agent Fleet opens never fails them.
export function metadataProblems(rules: PullRequestRules, metadata: PullRequestMetadata): string[] {
  const problems: string[] = [];
  if (rules.titlePattern && !patternOf(rules.titlePattern).test(metadata.title)) problems.push(`title "${metadata.title}" does not match ${rules.titlePattern}`);
  if (rules.branchPattern && !patternOf(rules.branchPattern).test(metadata.branch)) problems.push(`branch "${metadata.branch}" does not match ${rules.branchPattern}`);
  if (rules.bodyPattern && !patternOf(rules.bodyPattern).test(metadata.body)) problems.push(`description does not match ${rules.bodyPattern}`);
  const protectedFiles = metadata.changedFiles.filter((file) => rules.protectedPaths.some((path) => file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`)));
  const changeRequestFile = rules.changeRequestFile;
  if (protectedFiles.length > 0 && changeRequestFile && !metadata.changedFiles.some((file) => (file.split("/").at(-1) ?? "").includes(changeRequestFile))) {
    problems.push(`changes protected files (${protectedFiles.join(", ")}) without a ${changeRequestFile}`);
  }
  return problems;
}
