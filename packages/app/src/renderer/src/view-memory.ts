import type { BoardFilter, BoardView } from "./app-state";

const VIEW_KEY = "agent-fleet.view";
const FILTER_KEY = "agent-fleet.filter";
const VIEWS: readonly BoardView[] = ["fleet", "tasks", "prs", "workers", "agents", "workflows"];

export function readItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Storage can be blocked; the app then starts from its defaults.
    return null;
  }
}

export function saveItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Remembering view choices is a convenience: when storage is blocked the app keeps working with its defaults.
    return;
  }
}

function isBoardView(value: string | null): value is BoardView {
  return value !== null && (VIEWS as readonly string[]).includes(value);
}

export function readSavedView(fallback: BoardView): BoardView {
  const saved = readItem(VIEW_KEY);
  return isBoardView(saved) ? saved : fallback;
}

export function saveView(view: BoardView): void {
  saveItem(VIEW_KEY, view);
}

export function readSavedFilter(fallback: BoardFilter): BoardFilter {
  const saved = readItem(FILTER_KEY);
  if (!saved) return fallback;
  try {
    const parsed: unknown = JSON.parse(saved);
    if (typeof parsed !== "object" || parsed === null || !("kind" in parsed)) return fallback;
    if (parsed.kind === "all") return { kind: "all" };
    if ((parsed.kind === "workspace" || parsed.kind === "project") && "id" in parsed && typeof parsed.id === "string") return { kind: parsed.kind, id: parsed.id };
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveFilter(filter: BoardFilter): void {
  saveItem(FILTER_KEY, JSON.stringify(filter));
}

export function readSavedText<T extends string>(key: string, isAllowed: (value: string) => value is T, fallback: T): T {
  const saved = readItem(key);
  return saved !== null && isAllowed(saved) ? saved : fallback;
}
