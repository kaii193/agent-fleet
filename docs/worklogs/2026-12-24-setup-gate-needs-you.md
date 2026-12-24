# Person work always shows in "Needs you", and a confirmed setup lets the worker merge

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person sees every pull request that waits for them, does the setup, confirms it in the app, and the pull request merges by itself.

## Success criteria

- C1 A pull request with open setup is not merged, and its task is in "Waiting for setup".
- C2 A finished task whose pull request no agent moves forward is in "Pull request needs you", with one action; one an agent still handles is in "Waiting for merge".
- C3 One notification per item that enters "Needs you"; a click opens it; a restart repeats nothing. The number is in the header and on the tray.
- C4 Confirming ticks exactly the listed boxes, records who and when, and the next check merges. CI, review and conflicts still block.
- C5 Boxes ticked on GitHub count too; a refused update leaves everything as it was and shows the error.
- C6 After-merge work and notes never block. The same item from several agents appears once.
- C7 Unlabelled lines and old state files behave as before. No agent tool confirms setup.

## Decisions and trade-offs

- The labels `[before-merge]`, `[after-merge]` and `[note]` stay in the pull request, because a setup line containing "sau khi deploy" would otherwise be read as after-merge work.
- `standingOf` in `packages/shared` is the one rule for what happens next to an open pull request; the board, the PRs tab, the detail and the notifications use it.
- One scanner reads and ticks the boxes, over every section for a person, so the gate and the confirmation cannot disagree.
- GitHub auto-merge is not turned on while setup is open: it would merge without asking the PR Reviewer Worker.
- The person confirming is the Windows account the daemon runs as. It is stored only in `state.json`.
- "Check PRs now" checks the pull requests first and the landings after, so a merge it makes shows at once.
- The time of the worker's last check is read back from its activity log at start, so a daemon restart does not make items leave "Needs you" and return.
- An agent's fix task that waits for a person puts its pull request in "Pull request needs you", naming that task.
- `daemon-client.ts` dropped the notification `pull-request-reviews-updated`, so the app only saw new reviews after a reload. The list is now typed against the protocol, and a missing name fails the type check.
- Merging with the theme choice kept both sides. `withIsolatedApp` has one `restartApp`, which returns the page, because both checks need it.
- The end-to-end results below were repeated on the merged code; the unit test line is from before the merge.

## How to verify

```bash
node scripts/e2e/setup-gate-check.ts [folder for the screenshots]
node scripts/e2e/pr-review-check.ts
node scripts/e2e/stuck-check.ts
node scripts/e2e/rescue-check.ts
node scripts/e2e/board-layout-check.mjs
node scripts/e2e/task-detail-check.mjs
node scripts/e2e/theme-check.mjs
pnpm exec vitest run packages
```

They start isolated daemons and apps with a fake GitHub and call no model.

## Result

```
59/59 checks passed          setup-gate-check.ts
33/33 checks passed          pr-review-check.ts
39/39 checks passed          stuck-check.ts
21/21 checks passed          rescue-check.ts
73/73 checks passed          board-layout-check.mjs
88/88 checks passed          task-detail-check.mjs
31/31 checks passed          theme-check.mjs
Tests  330 passed (330)      packages/daemon and packages/app
```

## Not done / follow-ups

- `scripts/e2e/landing-check.mjs` was not run: it calls the real model.
- `scripts/e2e/acceptance-check.ts` fails 5 of its 41 checks, the same 5 as on the commit this work started from.
- Person work written by sub-tasks and by fix tasks is not carried into the pull request of the feature or the fixed pull request.
- New person work of a reopened task is not written into its pull request when that is already open.
- GitHub has no conditional update for a description: an edit made between Agent Fleet's read and write can be lost.
