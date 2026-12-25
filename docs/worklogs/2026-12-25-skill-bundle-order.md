# An older app never overwrites newer installed skills

Date: 2026-12-25 · Status: DONE for the task's own checks; `pnpm typecheck`, `pnpm lint` and `pnpm test` are run by Agent Fleet and were not run here

## Goal
An unedited skill installed by a newer app or `install.mjs` stays as it is when an older app starts.

## Success criteria
- [x] C1: a newer unedited copy and its marker are unchanged after an older bundle syncs, and the state is `current`
- [x] C2: this also holds when both bundles have the same package version
- [x] C3: `install.mjs` and the daemon write the same orderable marker through one function
- [x] C4: older copies are still updated, hash-only markers are read, edited and unknown copies are kept; `skill-installer.test.ts` is unchanged
- [x] C5: the table in `skills/README.md` has a row for a copy newer than the app
- [x] C6: a real isolated daemon keeps a copy with a higher revision

## Decisions and trade-offs
- A version's `revision` is its place in `EARLIER_RELEASE_HASHES`: it needs no package version, clock or git at run time.
- The list now ends with the current version of each skill, and a test requires it. Whoever changes a skill appends its hash.
- A kept newer copy is reported as `current`: no new state in the protocol.
- An edited copy from a newer bundle is no longer told that an older app has a "new version".
- A hash-only marker whose hash is not listed is updated as before: nothing in it shows its age.
- Known limit: an app built before this change still overwrites newer skills until it is updated.

## How to verify
```bash
pnpm exec vitest run packages/daemon/test/skill-bundle-order.test.ts packages/daemon/test/skill-bundle-same-version.test.ts packages/daemon/test/skill-marker-shared.test.ts packages/daemon/test/skill-installer.test.ts
node scripts/e2e/skill-bundle-order-check.ts
node scripts/e2e/skill-history-check.ts
```

## Result
```
the three new test files before the fix:  18 failed (keep-newer: expected "current", received "updated")
all skill test files with the fix:        Test Files  8 passed (8), Tests  71 passed (71)

skill-bundle-order-check:
PASS the older bundle keeps the newer af-setup and its marker
PASS the newer bundle updates the older af-setup
PASS the older bundle keeps the newer af-fleet-task and its marker
PASS the newer bundle updates the older af-fleet-task
PASS the daemon keeps the newer af-setup and its marker
PASS the daemon reports it as current, with no new version
PASS the daemon still updates the older af-fleet-task
PASS a row says that a newer copy is kept

skill-history-check:
commits read: 35, distinct versions: 45, skills: 18, hashes in the table: 45
missing hashes: 0
versions released on this branch: 32, missing or out of order in the table: 0
PASS
```

## Not done / follow-ups
- None.
