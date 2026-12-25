# GitHub builds and publishes after a merge into master

Date: 2026-12-25 · Status: DONE in code and checks; the workflows have not run on GitHub yet

## Goal

A merge into `master` that changes the app publishes a new version without a person, and every pull request is checked first.

## Success criteria

- C1 Every pull request into `master` runs typecheck, lint and test on Windows, read-only, without secrets.
- C2 Changes in `packages/`, `scripts/agent-tools/` or the lockfile release; docs alone do not; a person can start it.
- C3 The version is the newest plus one, or the higher one in the app; two releases in turn differ and never overlap.
- C4 `master` gets no commit.
- C5 A failed check, a failed upload or a wrong sha256 leaves no public release.
- C6 The installer has the name the app looks for.
- C7 The notes list the commit titles unchanged, and no title runs as a command.
- C8 Only the publish job may write, with `GITHUB_TOKEN` only; every action is official and pinned to a commit.
- C9 A release by hand and the update in the app work as before.

## Decisions and trade-offs

- The workflows are in `templates/github/agent-fleet-repository/`, because agents may not edit `.github/`. A person moves them.
- The newest version comes from the tags on origin, not from `package.json`, because the workflow commits nothing.
- Build and publish are two jobs: the write token is never in a job that runs code from packages. Publish trusts nothing from the build job without checking version, commit, sha256 and tag.
- After a failure only the workflow's own draft is deleted. A public release is never deleted, also when GitHub's answer to the publish call was lost.
- A release by hand now counts from the newest tag when that is higher than `package.json`; otherwise its default would always be refused.
- When only merge commits are new, the notes hold the title of the newest commit instead of being empty.
- The upload to the publish job overwrites, so "Re-run all jobs" does not stop at an artifact with the same name.

## How to verify

```bash
node scripts/e2e/release-workflow-check.mjs
node scripts/release.mjs --stage build
node scripts/e2e/update-check.mjs [folder for the screenshots]
pnpm exec vitest run scripts/lib
```

In a worktree with a long path, NSIS can stop at Windows' limit of 260 characters. There, set `CI=true` and `pnpm_config_virtual_store_dir_max_length=40` for the build, and run `CI=true pnpm install --frozen-lockfile` afterwards.

## Result

```
96/96 checks passed          release-workflow-check.mjs (about 40 seconds)
39/39 checks passed          update-check.mjs
40 passed                    vitest run scripts/lib
Built Agent-Fleet-Setup-0.1.72.exe ... Nothing was published.
```

With the lockfile path removed, one more write permission and the draft cleanup turned off, `release-workflow-check.mjs` fails on 6 lines, so it can fail.

## Not done / follow-ups

- The workflows have never run on GitHub. The first Check run is on the pull request after the files are moved; the first Release run is started by a person.
- The installer is not signed.
