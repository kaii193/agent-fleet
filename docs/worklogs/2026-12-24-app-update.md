# Update the app with one button

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

The app says when a newer release exists and installs it on one click, without losing work. A publisher releases with one script.

## Success criteria

- C1 A newer release: a header button with its version, and a dialog with both versions, the notes and Update.
- C2 The same version, an older one, a draft or a pre-release: no button.
- C3 Nothing running: download, stop the daemon, identical backup, installer once; 5 update backups kept, others untouched.
- C4 Wrong sha256, wrong size, no digest, cut-off download: file deleted, installer not called, the reason shows.
- C5 Agents running: the dialog names how many tasks run and offers "Update when idle" and "Update now".
- C6 Update when idle: queued tasks wait; it installs when the running steps end; cancel starts the queue again.
- C7 No network or a GitHub error: silent in the background, shown after "Check for updates".
- C8 The daemon does not stop: no installer, the reason shows, the daemon goes on.
- C9 The backup fails: no installer, the daemon is started again.
- C10 The first start on the new version says so once, and every interrupted task goes on, however many ran.
- C11 From source: `git pull`, no Update button.
- C12 `scripts/release.mjs` without `--publish` changes nothing, and refuses a dirty tree or anything but the latest `master`.

## Decisions and trade-offs

- The daemon has two new methods, `getUpdateReadiness` and `holdNewWork`. The hold is a 30-second lease in memory, so an app that crashes never leaves the queue stuck, and `state.json` has no new field.
- "Idle" also covers the work after a run (saving the step, landing, gathering), so an update never cuts a pull request in half.
- The daemon counts as stopped only when its process is gone, so the backup is the last state.
- Once the daemon starts to shut down, an agent it cuts off is not a failed run: the run stays `running` in the state, and the next start marks it interrupted and repeats the step. Nothing new starts in that time, also not an agent whose worktree was still being prepared. Before, the agent that exited first was saved as failed and its task waited 15 minutes. Runs that ended by themselves or were stopped by a person keep their outcome.
- Plain "Update" uses the same path as "Update when idle": a task that starts in the last second is waited for, not cut off.
- The download address is fixed in the app; the address in GitHub's answer must equal it. The file is hashed while it downloads and again just before it starts.
- `AGENT_FLEET_UPDATE_TEST_API`, `_INSTALLER` and `_VERSION` replace the server, the installer and the version in checks. The installed app ignores them; from source they also need a separate data folder and pipe.
- The Tasks, Agents and Workflows panels no longer report "Not connected" while the app waits for its first answer. After an update the daemon always starts cold, so that error showed under "Updated to …" each time.

## How to verify

```bash
node scripts/e2e/update-check.mjs [folder for the screenshots]
pnpm exec vitest run packages/app/src/main packages/daemon/test/work-hold.test.ts scripts/lib
```

It starts isolated daemons and apps with a fake release server, installer and agent, and calls no model.

## Result

```
39/39 checks passed          update-check.mjs (about 75 seconds)
31/31 checks passed          theme-check.mjs
73/73 checks passed          board-layout-check.mjs
3/3 checks passed            tray-check.mjs
```

Round 2, two tasks running at "Update now": the new check in `update-check.mjs` fails without the shutdown fix and passes with it.

```
FAIL 10 both interrupted tasks run again ... Fourth failed failed, Third developing interrupted+running      (fix disabled, 37/39)
PASS 10 both interrupted tasks run again ... Fourth developing interrupted+running, Third developing interrupted+running      (39/39)
```

The production code also read the real list of releases: the name, address and digest of 0.1.71 match what it expects, and its download was accepted and cancelled after the first bytes.

## Not done / follow-ups

- The real installer was not run, and nothing was published. The first real update must be watched by a person.
- The installer is not signed. The checksum proves the file is the one on GitHub, not who put it there.
- Downloads do not use a system proxy.
