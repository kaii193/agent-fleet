# Refresh button and remembered tab

Status: DONE

## Goal
The user said: "thêm nút refresh đi, tôi refresh lại bị mất tab, đang xem tab task mà refresh lại thì mất". Reloading the window sent the app back to the Fleet tab, and there was no way to reload data without reloading the window.

## Success criteria
1. A **↻ Refresh** button in the toolbar reloads everything from the daemon without reloading the page:
   - projects, runs, daemon info, tasks and workspaces;
   - the sweep, Storage and Team panels.

   The current tab and the selected task stay as they are.
2. Reloading the window (Ctrl+R or F5) reopens the last tab.
3. If storage is blocked, the app still works and starts on the default tab.

## Changes
- `view-memory.ts` (new) reads and saves the tab in `localStorage`, guarded.
- `App.tsx`:
  - the reducer starts from the saved tab, and every tab change is saved;
  - `refreshAll` reloads the snapshot and workspaces and remounts the panels through a `key`.
- `run-e2e.mjs`:
  - `launchApp` clicks Fleet so the older phases keep their starting tab;
  - new check R2.

## Result
`node scripts/e2e/run-e2e.mjs workspace`:
```
PASS R2 Refresh reloads data without leaving the Tasks tab, and reloading the window reopens the Tasks tab — after refresh=true after reload=true
SUMMARY: 14/14 passed
```
Gates: typecheck clean, lint=0, tests 138/138.

## Notes
- The app shares one profile across all its windows, including the e2e runs, so the remembered tab is shared too.
