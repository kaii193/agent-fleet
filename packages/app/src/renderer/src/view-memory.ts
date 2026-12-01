import type { BoardView } from "./app-state";

const STORAGE_KEY = "agent-fleet.view";
const VIEWS: readonly BoardView[] = ["fleet", "tasks", "agents", "team"];

function isBoardView(value: string | null): value is BoardView {
  return value !== null && (VIEWS as readonly string[]).includes(value);
}

export function readSavedView(fallback: BoardView): BoardView {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return isBoardView(saved) ? saved : fallback;
  } catch {
    return fallback;
  }
}

export function saveView(view: BoardView): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, view);
  } catch {
    // Remembering the tab is a convenience: when storage is blocked the app keeps working and starts on the default tab.
    return;
  }
}
