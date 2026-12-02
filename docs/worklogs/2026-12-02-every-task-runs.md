# A task that enters the system runs to its pull request

**Status:** PARTIAL. Items 1, 2 and 4 are DONE. Item 3 is BLOCKED: creating the Startup shortcut was refused by the auto-mode classifier, so the person has to run one command (below).

## Goal

"chỉ cần đảm bảo task vào hệ thống là task chắc chắn implement" — once a task is created, and not held by a person, it runs until its pull request without anyone's input. The only person gate left is merging the pull request.

## Success criteria

1. When the Supervisor finds a task unclear, the task still runs. It gains a plan step (feature parts too), and the planner is told the gaps to resolve from the code, with every decision recorded under Open Questions.
2. A crashing run is retried up to 3 times, one sweep apart. A planner that writes no plan, or an invalid repository order, is retried the same way instead of stopping the task.
3. Agent Fleet starts when the person logs in to Windows.
4. A Windows notification appears when a task truly stops (needs the person) and when a pull request is ready to merge.

## 1 and 2: done

- `finishReadinessCheck` no longer parks. On "needs-input" or no verdict, the task goes to Queued with `isUnclear: true` and the note "Not clear yet; a planner resolves it before development: …".
- `begin` adds the plan step from the Standard workflow when the task is unclear and its workflow has none.
- `startPlanning` passes the gaps to the planner.
- `MAX_AUTOMATIC_RETRIES` is now 3. The four planning failures call `failRetryably` instead of `parkAtCurrentStep`.

Check: `node scripts/e2e/epic-check.ts`. A new task "Vague fix" gets "needs-input" from the fake Supervisor.

```
without the change: FAIL a task the supervisor finds unclear still runs … — on-hold plan="" steps=
with the change:    PASS a task the supervisor finds unclear still runs: planned with the gaps, then implemented and landed — done plan="# Plan\n\nGaps resolved: yes\n" steps=plan>dev
24/24 checks passed (two runs)
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, recovery-check 6/6, restart-resume-check PASS.

## 4: done

`task-alerts.ts` (`alertFor`) decides when to show a Windows notification. App.tsx calls it on every `task-updated` notification, before dispatching:

- **"Task stopped and needs you"**: the system parked the task (`on-hold`, held, not checked). A person's own hold keeps `isChecked` and stays quiet.
- **"Pull request ready to merge"**: once, when a task without a parent reaches done with an open pull request. A feature part merging into its branch stays quiet.

Throwaway check (the user asked for no test files in the repository):

```
system stop  -> Task stopped and needs you: Add multiply
person hold  -> null
PR ready     -> Pull request ready to merge | repeat: null
feature part -> null
first sight  -> null
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## 3: blocked on one command

`scripts/start-fleet.cmd` starts the daemon and app with `pnpm dev`, with 3 slots unless `AGENT_FLEET_MAX_CONCURRENT` is set. From a plain `cmd` session, `pnpm` (11.18.0) and Git's `bash` both resolve.

Creating `Agent Fleet.lnk` in the Startup folder was refused by the classifier. The person runs the PowerShell one-liner from the hand-over once; deleting the shortcut undoes it.

Not verified end to end: no login has happened since. The next login, or a manual run of the shortcut while Agent Fleet is stopped, proves it.

## Failed work goes to Stopped and fixes itself; On hold means "not started"

**User rule.** "hold on là chưa làm còn làm mà bị lỗi review chưa đạt thì cần sửa lại chứ" — On hold is only for work a person has not started. Work that ran and failed must be picked up and fixed again, not parked on hold.

**Change.**
- `parkAtCurrentStep` is now `stopForAutomaticFix`:
  - the task goes to `failed` (the Stopped lane) with its progress kept and `isRetryable` set while `retryCount < 3`;
  - no hold, and no cascade: dependents stay Queued and wait;
  - after 3 automatic retries the reason ends with "Gave up after 3 automatic retries; it needs a person."
- `failRetryably` uses the same path.
- `retryFailedTasks` (every sweep) restarts a retryable Stopped task once it has been stopped for at least 15 minutes, so causes like docker being down or a missing permission can be fixed in the meantime. It resumes at the failed step, with fresh diagnoses.
- App:
  - Stopped cards show "Fixes itself · retry n/3" or "Needs you";
  - the lane hint explains both;
  - the Features strip says parts "will fix themselves" unless one needs a person;
  - a Windows notification fires only when a task gives up.

**Checks.**
- `node scripts/e2e/recovery-check.ts`:

  ```
  PASS an environment failure goes to Stopped for an automatic retry, with the diagnosis and no extra dev round — failed devRuns=1 retryable=true
  PASS no task was moved to On hold by the system
  7/7 checks passed
  ```

- `node scripts/e2e/sweep-check.ts` (the clock is driven by the script):

  ```
  [08:25] sweep 2: hung: failed retryable=true (stopped by the sweep)
  [08:25] sweep 3 (same minute: too soon to retry): retried=[]
  [08:40] sweep 4 (+15 min): retried=["Hangs every time"]; hung: planning retryCount=1; run active again=true
  [09:05] sweep 5: hung: failed retryCount=1 retryable=true
  ```

  Throughout, the dependent task stays in backlog, and the task a person stopped stays failed and not retryable.

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 24/24, restart-resume-check PASS.

## Clear rules for why a task could not fix itself

**User rule.** "phải đặt rule rõ ràng giống như lúc chạy môi trường test xong ko được vì giả lập thì ko tính" — the reason a task stops must come from a fixed list, with explicit rules, the same way "a simulated environment does not count".

| Kind | Rule given to the diagnosis | What the system does |
|---|---|---|
| code | the task's own code or tests are wrong, and the developer can fix them with its tools | recovery round with a new approach |
| conflict | merge conflict markers to resolve | recovery round resolves them |
| environment | a real service, data or setting is missing or unreachable. **A check that passes only against fakes, mocks or a simulated environment does not count as done: it is environment.** | Stopped, retried automatically after 15 minutes (3 times at most) |
| permission | the work needs a command the developer may not run; the exact command must be named | Stopped, **not retried**, "Only a person can fix this" |
| spec | the task is contradictory, impossible or undecidable from the code; the conflicting requirements must be named | Stopped, **not retried** |

The diagnosis must end with `Needed: <what a person must do, or nothing>` and `Diagnosis: <kind>`. The task stores `failureKind`. Its failure reason reads `<kind>: <root cause>` plus `Needed: …`, and the Stopped card shows "Needs you · <kind>".

**Check.** `node scripts/e2e/recovery-check.ts`, with a new "Needs permission" task:

```
PASS an environment failure goes to Stopped for an automatic retry … retryable=true note="environment: … Needed: start the local database"
PASS a missing permission stops for a person, names the command and is not retried — "permission: … Needed: allow the command `make migrate` …"
8/8 checks passed
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 24/24, restart-resume-check PASS.

## Fix: preflight and diagnosis ran tools as if they were checks

**Symptom.** The preflight before the restart never printed a result; gf-assistant-server timed out at 150 s. It ran every allowed command, including the new tools:

- `docker exec -i … psql` waited for input forever;
- `remove-file.mjs` with no argument exited with its usage text and counted as a FAIL.

The diagnosis evidence (`compareChecks`) had the same flaw, so a diagnosis in gf-assistant-server would have waited 10 minutes on psql.

**Fix.**
- `isCheckCommand` keeps only commands that name a check (test, pytest, vitest, jest, lint, check, typecheck, validate); preflight and `compareChecks` both use it.
- Every check now runs with stdin closed, so no command can wait for input.

**Check.**

```
before: gf-assistant-server: exit=124 after 150s
after:  gf-assistant-server @ origin/dev: `.venv/Scripts/python -m pytest` NO TESTS …
        gofind-method @ origin/main: `node tools/validate-skills.js` PASS
        Preflight passed … preflight exit=0 after 5s
recovery-check (the fake team now also has a tool command):
        PASS the evidence runs check commands only, never tools
        9/9 checks passed
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## Fix: the remove tool was allowed but still denied

**Symptom.** d477381b stopped with `permission`. Its dev run called `node C:/Users/DRT-PD3/projects/agent-fleet/scripts/agent-tools/remove-file.mjs docs/customer-kb/GoFind_Customer_Guide.md`, which exactly matches the allowed command, and was denied.

**Cause, found with real `claude -p --model haiku` runs:**

```
rule form `Bash(<cmd>:*)`, no settings:              OK removed docs\old.md
the daemon's full settings:                           DENIED
the same without blockReadsOutsideWorkingDirectories: OK removed docs\old.md
```

`blockReadsOutsideWorkingDirectories` also blocks a shell command that runs a file outside the working directories, and the tool lives in the agent-fleet repository.

**Fix.** The read block stays. Every run gets `--add-dir <agent-fleet>/scripts/agent-tools`, so the tool can be read and run, plus the deny rule `Edit(//c/…/scripts/agent-tools/**)`, so an agent cannot rewrite the tool to delete outside its worktree.

**Checks** (real runs):

```
read the tool: OK · run it: OK removed docs\old.md · Edit the tool: DENIED "File is in a directory that is denied by your permission settings." · tool unchanged (git status clean)
with the exact arguments buildClaudeArgs now produces (spawned without a shell, like the daemon): OK removed docs\old.md
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## mvp worktrees install their own packages; long-path cleanup; Git Bash first in PATH

**Symptoms.**
1. d312bf3f (mvp) stopped with "environment". Vitest rejected `Denied ID C:/GoFind/…`: the worktree's `node_modules` were junctions to the main checkout, which vite's file-system guard treats as outside the root.
2. `/bin/bash` resolved to WSL's `bash.exe`. The daemon had been started from PowerShell, so its PATH put `C:\Windows\System32` before Git.
3. `git worktree remove` failed with "Filename too long" on mvp worktrees, leaving them on disk.

**Changes.**
- Repositories can declare `setup` commands in team.json. They run once, in Git Bash, when a worktree is created; a failure raises `WorktreePrepError` with the output tail. mvp now uses `setup: ["pnpm install --frozen-lockfile --prefer-offline"]` and no `node_modules` links. The base-commit worktree used for diagnosis evidence gets the same setup.
- The daemon puts `C:\Program Files\Git\usr\bin` and `…\Git\bin` first in its PATH on Windows (`preferGitBash`), so agents and checks use Git Bash however the daemon was started.
- Worktree removal retries with `core.longpaths=true`, then falls back to removing the folder with Node and running `git worktree prune`.

**Checks** (real mvp repository):

```
setup took 48s, disk used ≈ 847 MB
vitest exit 0 — Test Files 935 passed (935), Tests 15217 passed (15217), no "Denied ID"
cleanup before the fix: Filename too long (worktree left on disk)
cleanup after the fix: {"outcome":"deleted"} in 12s | still on disk: false | git worktree list: 0
preferGitBash: C:\Program Files\Git\usr\bin | C:\Program Files\Git\bin | C:\Windows\System32 | …
```

The disk cost is about 850 MB per mvp task while it runs, not the "few tens of MB" I first claimed. It is freed when the worktree is removed.

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 25/25, recovery-check 9/9.
