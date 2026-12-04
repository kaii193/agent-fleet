# Agent Fleet commits under the machine's git identity, with the header line only

**Status:** PARTIAL. The Agent Fleet side is done. The repository setting that keeps GitHub's own squash body out of merges made in the GitHub UI is not changed (see Follow-ups).

## Goal

gofind-assistant#47 was squash-merged in the GitHub UI. Its commit had a list of the branch's commits as body and `Co-authored-by: agent-fleet <agent-fleet@localhost>`. Both break the commit rule (header line only, no AI attribution). The trailer came from Agent Fleet committing as `agent-fleet <agent-fleet@localhost>`. The body came from the repositories' squash setting `COMMIT_MESSAGES`. Merges made by the PR Reviewer Worker were already one line (#52, mvp#1414, gofind-method#27).

## Success criteria

- C1 Every commit and merge commit Agent Fleet makes is authored by the git identity configured on the machine, so GitHub has no other author to add as `Co-authored-by`.
- C2 Every commit message Agent Fleet writes is one header line, even if the title it is given has more lines.
- C3 Gates pass.

## Result

C1, C2 (`node scripts/e2e/commit-identity-check.ts`, real git, calling `systemLandingGit.commitAll` with a three-line message that ends in a Co-authored-by line):
```
PASS a landing commit is made — ahead of base: true
PASS it is authored by the git identity configured on the machine, not agent-fleet — configured identity
PASS its message is the header line only: no body and no Co-authored-by — "feat(memory): let findy remember customers"
3/3 checks passed
```
The same check against the previous code (stashed):
```
FAIL it is authored by the git identity configured on the machine, not agent-fleet — agent-fleet <agent-fleet@localhost>
FAIL its message is the header line only: no body and no Co-authored-by — "feat(memory): let findy remember customers\n\n* feat(memory): add worker heartbeat\nCo-authored-by: agent-fleet <agent-fleet@localhost>"
1/3 checks passed
```

C3:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25 · rescue-check 18/18 · restart-resume-check 4 PASS.

## Follow-ups

- A squash in the GitHub UI still uses GitHub's default body (the list of the branch's commits) until each repository's squash setting is "pull request title" with a blank body. The change to gofind-brd was refused by the session's permission check. The other three repositories need an admin. The command for each repository:
  `gh api -X PATCH repos/Go-Find-VN/<repo> -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=BLANK`
- The commit already on gofind-assistant `dev` (#47) is left as it is; fixing it would rewrite `dev`'s history.
