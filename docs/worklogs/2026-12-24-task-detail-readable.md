# The task page says what a task does, where it is and whether it needs you

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person opens any task and understands it at once: a short Vietnamese summary, the progress, and what they must do. The long brief for the agents is folded.

## Success criteria

- C1 At 1600x950 the summary, status and progress show without scrolling; the full brief is folded and opens complete.
- C2 A worker task with an English brief shows a Vietnamese summary, and no file name before a fold is opened.
- C3 One model call per description, also after reopening and restarting; a changed description is summarized again.
- C4 When the model fails, the page shows the title and the status, and no technical text.
- C5 A finished task is summarized only when a person opens it, and does not move on the board.
- C6 "Needs you" shows the action and its buttons, only on tasks that wait for a person.
- C7 A criterion is at most two lines with its mark; a click shows how it is proven and the evidence.
- C8 Light and dark, 1600 and 1100 pixels wide, contrast from 4.5:1.
- C9 Every button and section that was there still works.
- C10 The task guide and both of its examples start a description with `Tóm tắt:`.

## Decisions and trade-offs

- `summarizeTaskOnOpen` is its own daemon method. The MCP tool `get_task` also calls `getTaskDocuments`, so using that one would summarize finished tasks nobody opened.
- Saving a summary keeps `updatedAt`, which decides archiving, board order, retries and the rescue worker.
- `descriptionSummary` is cleared when the description changes. That needs no hash, and a slow reply to the old text is dropped.
- After a model failure the timer does not try again. Opening the task, a new description or a daemon restart does.
- Only the first line of a description can be its summary line. A pasted review report also has a `Summary:` line, and the page took that one (found by QC). Labels inside `<<<` and `>>>` are not made headings either.
- File names are hidden in every title on the page: heading, fallback summary, feature links and the task it waits for. The original title is one click away. The board and the list keep the original title.
- A model summary that names a file is refused; the page then shows the title and the status.
- Linked env files and each repository's `.env` are masked in the model's input. Values under 8 characters are not, as in `secret-mask.ts`.
- `AGENT_FLEET_CLAUDE` may name a `.mjs` file for summaries, as `AGENT_FLEET_GH` already can.
- The new check has its own helpers in `scripts/lib/app-harness.mjs`; `board-layout-check.mjs` is unchanged, so it still proves the board.

## How to verify

```bash
node scripts/e2e/task-detail-check.mjs [folder for the screenshots]
node scripts/e2e/board-layout-check.mjs [folder for the screenshots]
```

They start isolated daemons and apps, and call no model and no GitHub.

## Result

```
88/88 checks passed          task-detail-check.mjs
71/71 checks passed          board-layout-check.mjs
```

The real model was not called: the summaries in the check come from `fake-summarizer.mjs`. In the check, six button requests reach the daemon and are refused, because the sample tasks have no agent, proof file or git repository behind them.

## Rollback

Install the older version. It ignores `descriptionSummary` in `state.json`. This was not run.

## Not done / follow-ups

- `board-layout-check.mjs` and `app-harness.mjs` hold similar helpers; share them.
- The updated guide reaches `~/.claude/skills` with the next install.
- Look at the first summaries the real model writes, for tone and length.
