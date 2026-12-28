# Advice to get a default skill back names the button that does it

Date: 2026-12-28 · Status: DONE for the task's own checks; `pnpm typecheck`, `pnpm lint` and `pnpm test` are run by Agent Fleet and were not run here

## Goal
Default skills are installed only when the daemon starts, and the daemon outlives the app. The app and the READMEs therefore tell the user to press "Khởi động lại daemon" in the Agents tab, not to restart Agent Fleet.

## Success criteria
- [x] C1: a deleted default skill stays missing after the app is closed and opened again, and comes back after the button is pressed
- [x] C2: the message about an edited default skill names the button and no longer says to restart Agent Fleet
- [x] C3: the message about a folder that is not writable does the same
- [x] C4: `README.md` and `skills/README.md` give the same advice
- [x] C5: an optional skill is still told to run `node scripts/install.mjs`

## Decisions and trade-offs
- The English sentences quote the button's Vietnamese name, because that is the text on it. The check compares the quoted name with the real button.
- Only the button in the Agents tab is named, not the tray menu entry that does the same.
- The new check lets the app launch its own isolated daemon. The daemon of `withIsolatedApp` is started by the script, so the app's button cannot start it again.

## How to verify
```bash
node scripts/e2e/skill-advice-follow-check.ts
node scripts/e2e/optional-skill-advice-check.ts
node scripts/e2e/skills-notice-check.mjs
```

## Result
```
before the change:
  skill-advice-follow-check:    FAIL: 12 of 23 checks passed (only wording checks failed)
with this change:
  skill-advice-follow-check:    PASS: 23 of 23 checks passed
  optional-skill-advice-check:  PASS: 24 of 24 checks passed
  skills-notice-check:          PASS: 41 of 41 checks passed
```

## Not done / follow-ups
- `README.md:397` says to open the app when no `af-*` skill is installed. With a daemon already running, opening the app installs nothing.
