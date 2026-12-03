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

## 0.1.18: a compact Runs tab

The person found the Runs tab hard to read: every run of every task was a full card.

- Each task is one collapsible row. The row has the title, the number of runs, the total cost, and a timeline of small chips, oldest first, such as `Plan 1m ✓ → Develop 41m ✓ → Diagnose 47s ✓ → Review 2m ✓`. Chips are coloured by status.
- A task with a running or queued run opens by itself; the others open on click and show the run cards as before.
- PR Reviewer Worker runs are one group, "Workers › PR Reviewer Worker", with one chip per pull request (`PR #1403 30s ✓`). Before, each review was its own "Quick run" group, titled with its whole prompt.

This was checked against the live daemon, read-only, with the built app: 11 task rows, and no cards open while nothing runs. The timeline also shows where the money goes. "Findy trả lời đúng bước tiếp theo" took 47 runs ($21.16) of Develop → Diagnose → Review rounds.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.19: shorter timelines

Reviewing 0.1.18 in a screenshot showed a 47-run task wrapping its timeline over five lines. The timeline now shows the last 8 steps, with a "+N earlier" chip whose tooltip counts the hidden steps. A line above it counts every step by kind, for example "12 Review · 20 Develop · 15 Diagnose". Each task now takes three lines at most. This was checked in a screenshot against the live daemon. Typecheck 0 errors, lint exit 0.

## 0.1.20: the Runs tab as a table

The person still found the run timelines hard to read, and chose the "compact table" option from three mock-ups.

- **Running now** lists each active run: agent, step, task, elapsed time.
- **Last 24 hours** is one table for every repository in the workspace. It has one row per task, newest activity first, with these columns: Task (status dot, a Feature chip), Repository, Last step, At, Runs and Cost.
  - Clicking a row lists its runs in time order: start time, step, agent, status, duration, and the failure or goal feedback. Clicking a run opens it.
  - PR Reviewer Worker runs are one row ("workers"), and each of its steps is shown as `PR #n`.
- `ProjectLanes.tsx` and `RunCard.tsx` were removed because nothing uses them any more. `run-e2e.mjs` U1 now checks the table and the Running now list instead of the lanes; it was not run this time, because it starts real agents.
- Left as a follow-up: `groupRunsByProject` in `console-model.ts`, and its tests, are now unused, as is the old lane CSS.

Checked in a screenshot against the live daemon: 10 task rows, and an empty Running now list. Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.25: a time filter, and view choices that survive a reload

- The Tasks tab, both Board and List, has a time filter: **Any time · Active today · Active this week**. A task's activity time is the latest of when it was created, when it last changed, and when any of its runs started or finished. The week starts on Monday at local midnight.
- Ctrl+R lost the selected repository and filters. It also lost the PRs and Workers tabs, because the saved-tab list predates them. After a reload the app now keeps the tab, the workspace or repository picked in the left rail, the Board/List layout (already kept before), the feature filter and the time filter. A saved repository or workspace that no longer exists falls back to all.

Checks:
```
today starts Thu Dec 03 2026 00:00:00
week starts  Mon Nov 30 2026 00:00:00
sunday week  Mon Nov 30 2026 00:00:00
today today,run-today
week this-week,today,run-today
all old,this-week,today,run-today
```
In the built app against the live daemon:
```
before reload: {"title":"GoFind / mvp","tab":"Tasks","time":"today"}
after reload:  {"title":"GoFind / mvp","tab":"Tasks","time":"today"}
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.27: a clearer Team tab, and an app icon

The person found the Team tab hard to read, asked why only one shared skill shows, and asked for a Claude-like or agent-workflow icon.

- **How tasks flow** comes first. Each workflow is drawn as a chain of steps with icons: Check (Supervisor) → Plan → Develop (repo developer) → Review → Pull request.
- Agents are grouped by what they do: Checks new tasks, Plans, Develops (one per repository), Reviews. Each card shows a ✳ mark, the model as a badge, the repositories, the skills, and one short line of allowed commands; Windows paths are shortened to file names, and the full list is in the tooltip and the editor.
- "Shared skills" is renamed "Skills every agent uses", with a line explaining it. Only `gf-start-coding` shows because it is the only shared skill in `team.json`; the agents' own skills are on their cards.
- `RoleIcon.tsx` holds inline SVG icons for check, plan, develop, review, worker and pull request.
- App icon: `packages/app/build/icon.svg`, rendered to a 512 px `icon.png` with Electron, and used by electron-builder for the exe and installer. It shows an orange ✳ branching into parallel agent nodes that meet in a green check.

Checked with screenshots of the Team tab against the live daemon, and of the rendered icon. Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.28: a skill checklist instead of a search-only picker

A screenshot from the person: in "Shared skills for GoFind", typing `gf-sát` (the Vietnamese keyboard turned "sta" into "sát") showed "No skill matches". The list also only appeared as a dropdown after typing.

- `SkillPicker`, used by the shared skills editor and the agent editor, always shows every installed skill as a checklist: a checkbox, the name, and a one-line description. Chosen skills come first, and the label counts "N chosen of M installed".
- The filter is in `skill-match.ts`. It ignores Vietnamese diacritics (NFD, marks removed, đ→d) and matches the name, the description, or the name's letters in order. So `gf-sát` and `gfsat` find `gf-start-coding`, and `chuan hoa` finds `gf-brd-format`.
- The shared skills dialog explains that every agent in the workspace loads these before it starts, that each one costs tokens on every run, and that `gf-start-coding` holds the coding standards.

```
"gf-sát"     gf-start-coding
"gfsat"      gf-start-coding
"review"     gf-review-diff
"chuan hoa"  gf-brd-format
"đẹp"        gf-brd-format
"zzz"        (none)
rows for gf-sát: gf-start-coding, …   rows with empty filter: 77   (built app, live daemon)
```
The first screenshot showed squashed checkboxes from the global input styles; they now have a fixed 16 px size. Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.
