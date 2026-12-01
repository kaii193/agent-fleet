const STORAGE_KEY = "agent-fleet.rail-width";
export const DEFAULT_RAIL_WIDTH = 250;
const MIN_RAIL_WIDTH = 180;
const MAX_RAIL_WIDTH = 480;

export function clampRailWidth(width: number): number {
  return Math.round(Math.min(MAX_RAIL_WIDTH, Math.max(MIN_RAIL_WIDTH, width)));
}

export function readSavedRailWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampRailWidth(saved) : DEFAULT_RAIL_WIDTH;
  } catch {
    return DEFAULT_RAIL_WIDTH;
  }
}

export function saveRailWidth(width: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(width));
  } catch {
    // Remembering the sidebar width is a convenience: without storage it starts at the default width.
    return;
  }
}
