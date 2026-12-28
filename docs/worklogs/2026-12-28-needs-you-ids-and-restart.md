# "Needs you" counts works that differ only by an id, and asks for a summary again after a daemon restart

Date: 2026-12-28 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A card never hides a work because two setup items look alike, and never keeps its template sentence because the daemon restarted while the board was open.

## Success criteria

- C1 Without a summary, two works that differ only by a commit, a UUID or `C++` / `C#` count as two.
- C2 The same work with another task mention, or none, still counts as one.
- C3 After a daemon restart, a pending and a failed summary reach their cards without leaving the board.
- C4 While the connection is healthy, each note is asked once.
- C5 The confirm button and the merge conditions are unchanged.

## Decisions and trade-offs

- Ids are no longer removed from a work; only a task mention is. The mention now covers `task: <id>`, an id in backticks and several ids joined by "và", "and", "&" or a comma, which the blanket removal used to hide.
- An id without the word "task" before it tells works apart. The short and the full spelling of one commit therefore count as two: a doubtful pair shows a higher count and never hides a work.
- `+`, `#` and `%` count only when they are attached to the end of a word.
- The app forgets what it asked when the connection is lost, and asks nothing until it is back. The daemon is unchanged: a new one has already forgotten the notes it tried.
- A refused request is asked again at the next clock tick of the board (at most 15 seconds). Each error draws the board again, so asking at once would loop for as long as the daemon refuses.
- A summary that fails while the daemon keeps running is still not asked again until the note changes or the daemon restarts.
- Two existing daemon tests were unstable and failed the gate, so they changed too; the daemon code did not. `run-processes.test.ts` scanned the whole machine for the fixed id `run-one`, so two test runs at once ended each other's processes; each run now has its own id. `card-summary.test.ts` waited a fixed 20 ms while the daemon read `.env` files; it now waits for the result.

## How to verify

```bash
pnpm exec vitest run packages/shared/test/needs-you-works-with-ids.test.ts packages/app/src/renderer/src/asked-card-notes.test.ts
node scripts/e2e/card-summary-restart-check.ts [folder for the screenshots]
node scripts/e2e/needs-you-card-check.ts
```

They use the fake summarizer and the fake GitHub, and call no model.

## Result

```
8 failed | 5 passed   needs-you-works-with-ids.test.ts before the change
13 passed             the same file after it
5 passed              asked-card-notes.test.ts
FAIL (1)              card-summary-restart-check.ts without forgetting on disconnect:
                      "Timed out waiting for the pending summary to be asked again"
PASS                  the same script with it: asked 1 / 2 / 2 times (summarized / failed / pending)
77/77 checks passed   needs-you-card-check.ts
3 of 9 failed         run-processes.test.ts, three copies at once, before; 9 of 9 passed after
2 of 36 failed        card-summary.test.ts, twelve copies at once, before; 36 of 36 passed after
```

## Rollback

Revert the pull request. No saved data and no protocol change. This was not run.

## Not done / follow-ups

- The retry of a refused request is covered by the unit test only, not by the end-to-end script.
