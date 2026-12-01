# Review loop to goal (phase B) and landing by PR (phase C)

Status: DONE on sandboxes. No real repository is configured for PR landing yet; that needs the user's go-ahead for the first push.

## Goal
- B: a blocking review goes back to the developers, who fix it in the same worktree, until the review is clear or the repository's round limit is reached. Every finished task gets a `proof.md`.
- C: when a task finishes, its code lands the way each repository declares in `team.json`:
  - `local`: gather into a `fleet/` branch, as before; this is the default;
  - `pr`: push a branch named by the repository's CI rules and open a PR;
  - `pr-auto-merge`: the same, plus GitHub auto-merge once CI passes.
- High-risk tasks always stop at an open PR for a person. A task counts as done, and unblocks the tasks that depend on it, only once its PR has merged. Task worktrees start from the freshly fetched target branch.

## Success criteria
1. A blocking review starts a fix round in the same worktree, and a clear review finishes the task.
2. `proof.md` holds the goal outcome, the checks run with their output, and the review verdict.
3. A low-risk task with `pr-auto-merge` opens a PR whose title follows the repository's rules and whose body is the proof, turns on auto-merge, and is done once merged.
4. A task that depends on it sees the merged code.
5. A high-risk task opens a PR without auto-merge and stays in "landing" until a person merges.
6. typecheck, lint, and tests pass.

## Result
B (`scripts/e2e/review-loop-check.mjs`, real agents; the reviewer has a house rule about division by zero that the task did not mention):
```
stage=developing reviewRound=0 → reviewing → developing reviewRound=1 verdict=blocking → reviewing → done reviewRound=1 verdict=clear
final stage=done · dev runs=2 sharing 1 worktree(s)
proof.md: Goal: met · `node --test 2>&1 | tail -15` → ✔ add ✔ divide returns the quotient ✔ divide throws RangeError when divisor is 0 … pass 3 fail 0 · Verdict: clear
calc.mjs on fleet/…: divide throws RangeError("divide: divisor must not be 0")
```

C (`scripts/e2e/landing-check.mjs`, real agents, a local bare remote, and `scripts/e2e/fake-gh.mjs` standing in for `gh`; its "auto-merge" squash-merges the PR as if CI had passed):
```
T1 multiply -> developing · commit="feat(calc): add multiply function"      (from the repository's CLAUDE.md rule)
T1 multiply -> done · feat/add-multiply-a-b-75b60044 merged autoMerge=true https://fake.invalid/pr/1
T2 square -> checking                                                       (only after T1's PR merged)
T2 square -> done · feat/add-square-a-built-on-multiply-c90b7b66 merged autoMerge=true
origin/main: square(a) { return multiply(a, a); }                           (the dependency's code was visible)
PR #1 body starts: # Proof: Add multiply(a, b)
```
High risk (`--high-risk-only`):
```
T3 -> planning · commit="feat(calc)!: rename add export to sum"
T3 -> awaiting-approval → approved → developing
T3 -> landing · feat/rename-add-to-sum-6f15b30c open autoMerge=false · High risk: waiting for a person to merge
T3 PR still open after 40s without a person: state=OPEN autoMerge=false
T3 -> done after the person merged · origin/main has 9cc6fd7 feat(calc)!: rename add export to sum · run worktrees left: 0
```

The first C run exposed a goal-loop weakness. The developer ran its check in a form the allowlist refuses (most likely `cd … && node --test`), so the goal stayed "not met". Every agent with allowed commands is now told to run them exactly as written, from the current directory, with no `cd` and no `&&` or `;` chaining. The re-run passed.

Gates:
```
typecheck=0
lint=0
      Tests  138 passed (138)
```

## Deferred / risks
- Real GitHub has not been exercised: PR creation, auto-merge (the repository must allow it), and CI. The first real push needs the user's approval, and so does setting `landing` for each repository.
- A PR whose CI fails stays open in "landing". No agent fixes CI failures yet.
- A dependent task waits until its dependency's PR merges, so a slow CI queue holds it back.
- The repository's local CI and the BRD PR that `gf-create-pr` performs are not run on this path. BRD updates come from the BRD writer as part of the task.
