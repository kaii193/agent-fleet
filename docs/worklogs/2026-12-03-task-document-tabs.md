# Task document tabs and Pass on the feature strip

**Status:** DONE

## Goal

The person reviewing a task can read everything the agents wrote for it inside the app. They should not have to open `%LOCALAPPDATA%\agent-fleet\tasks\<id>\` by hand, above all when deciding between Pass → Done and Resume on a Stopped task. A stopped feature gets Pass → Done on its strip row as well.

Not in scope: diffs. They are long, and the Runs tab and the pull request already show them.

## Success criteria

- C1 `getTaskDocuments` also returns the diagnosis, the check evidence and the pull request body.
- C2 The task detail shows the documents as tabs (Plan · Review · Diagnosis · Checks · PR · Proof), and only the tabs that have a file. The tab that opens first depends on the stage: Stopped → Diagnosis, review → Review, done → PR.
- C3 **Open file** opens the document in the system editor. The main process opens only `.md` and `.diff` files under the tasks directory.
- C4 A stopped feature on the strip has a **Pass → Done** button.

## Result

C1 (`scripts/e2e/recovery-check.ts`):
```
PASS the task's diagnosis, checks and pull request body can be read for review — plan:no review:no diagnosis:yes checks:yes pullRequest:yes proof:yes
16/16 checks passed
```

C2: the built app was driven over the Chrome DevTools protocol, against an isolated daemon and data directory, with a task that had a diagnosis, check evidence and a pull request body:
```
tabs: Diagnosis* | Checks | PR
```
Screenshots were taken in dark and light themes, with the Diagnosis tab and then the Checks tab open. They showed the "Open file" label wrapping onto two lines, so the button no longer wraps.

C3, C4: type-checked and wired. They have not been clicked in the running app.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, epic-check 25/25.
