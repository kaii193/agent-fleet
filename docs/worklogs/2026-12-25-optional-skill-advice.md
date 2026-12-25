# Update advice for a kept optional skill leads to the new version

Date: 2026-12-25 · Status: DONE for the task's own checks; `pnpm typecheck`, `pnpm lint` and `pnpm test` are run by Agent Fleet and were not run here

## Goal
A restart does not reinstall an optional skill, so for those skills the app and the READMEs tell the user to run `node scripts/install.mjs` after deleting the folder.

## Success criteria
- [x] C1: every message about an edited or unknown-origin optional skill names the installer and not a restart
- [x] C2: every message about a default skill is word for word the same as before
- [x] C3: the split follows `DEFAULT_SKILL_NAMES` for every bundled skill, with no second list
- [x] C4: after its folder is deleted, a start brings back a default skill and not an optional one
- [x] C5: both READMEs give separate advice for default and optional skills
- [x] C6: `skill-installer.test.ts` and `skills-notice-check.mjs` pass unchanged

## Decisions and trade-offs
- The daemon's report carries `installsWhenMissing`, so the app follows what the running daemon does. The field is on the report, not on each skill, because existing tests compare each skill's status exactly.
- The field is optional: an older daemon does not send it. The app then advises the installer, which is true for every skill.
- Mixed cases get one sentence per group (edited or unknown, default or optional).
- Known limit, not new: `install.mjs` always writes to `~/.claude/skills`, whatever `AGENT_FLEET_SKILLS_DIR` says.

## How to verify
```bash
pnpm exec vitest run packages/daemon/test/optional-skill-advice.test.ts packages/daemon/test/skill-installer.test.ts
node scripts/e2e/optional-skill-advice-check.ts
node scripts/e2e/skills-notice-check.mjs
```

## Result
```
before the change:
  optional-skill-advice.test.ts:   Tests  4 failed | 2 passed (6)
  optional-skill-advice-check:     FAIL: 6 of 24 checks passed
with this change:
  optional-skill-advice.test.ts:   Tests  6 passed (6)
  skill-installer.test.ts:         Tests  13 passed (13)
  optional-skill-advice-check:     PASS: 24 of 24 checks passed
  skills-notice-check:             PASS: 41 of 41 checks passed
```

## Not done / follow-ups
- None.
