# Unedited skills from any older installer are recognised and updated

Date: 2026-12-25 · Status: DONE for the task's own checks; `pnpm typecheck`, `pnpm lint` and `pnpm test` are run by Agent Fleet and were not run here

## Goal
An unedited skill copied by any older `install.mjs` is updated on start, and a copy whose origin cannot be proven is no longer called "you changed it".

## Success criteria
- [x] C1: every version in the history that could have been copied without a marker is in `EARLIER_RELEASE_HASHES`
- [x] C2: an unmarked, unedited copy older than `871eecb` is updated; the test fails with the installer from `3337e02`
- [x] C3: an unmarked copy that matches nothing is reported with `isOriginUnknown` and its files stay
- [x] C4: the app and `install.mjs` use a different sentence for an unknown copy and an edited one
- [x] C5: the README and the two skills describe what the app has today
- [x] C6: `skill-installer.test.ts` passes unchanged

## Decisions and trade-offs
- `state` stays `edited` for an unknown copy and a separate field tells the two apart: an existing test fixes that state.
- A broken marker, a link and a file in place of the folder count as unknown: nothing proves an edit.
- `18ea3b8c…82fa3` is `af-fleet-task` at `7032988`, so it is in the table.
- Known limit: some versions are only on branches outside `master`. In a clone without those branches `skill-history-check.ts` reports their hashes as matching no version and fails.

## How to verify
```bash
node scripts/e2e/skill-history-check.ts
pnpm exec vitest run packages/daemon/test/skill-installer-older-versions.test.ts packages/daemon/test/skill-installer-unknown-origin.test.ts packages/daemon/test/skill-installer.test.ts
node scripts/e2e/default-team-check.ts --shots <folder>
node scripts/e2e/skills-notice-check.mjs
```

## Result
```
commits read: 31, distinct versions: 43, skills: 18, hashes in the table: 43
missing hashes: 0
unreadable versions: 0
table hashes that match no version: 0
18ea3b8c746d04f3e888da4250a32fe2ef6f4e3bac19e5177d12984c37082fa3: matches af-fleet-task at 0a47b0a, 7032988; in the table

with the installer from 3337e02:  Tests  5 failed | 1 passed (6)
with this change:                 Tests  19 passed (19)

default-team-check:   PASS: 67 of 67 checks passed
skills-notice-check:  PASS: 41 of 41 checks passed
```

## Not done / follow-ups
- None.
