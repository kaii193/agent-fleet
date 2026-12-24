import { isThemeChoice, type ThemeChoice } from "../../ipc-contract";
import { readSavedText, saveItem } from "./view-memory";

const THEME_KEY = "agent-fleet.theme";

export function readSavedTheme(): ThemeChoice {
  return readSavedText(THEME_KEY, isThemeChoice, "system");
}

async function applyWindowTheme(choice: ThemeChoice): Promise<void> {
  try {
    const response = await window.agentFleet.setWindowTheme(choice);
    if (!response.ok) console.error("The window frame did not follow the theme", response.error);
  } catch (error) {
    console.error("The window frame did not follow the theme", error);
  }
}

export function applyTheme(choice: ThemeChoice): void {
  document.documentElement.dataset["theme"] = choice;
  void applyWindowTheme(choice);
}

export function chooseTheme(choice: ThemeChoice): void {
  applyTheme(choice);
  saveItem(THEME_KEY, choice);
}
