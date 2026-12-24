import { useState } from "react";
import { isThemeChoice, THEME_CHOICES, type ThemeChoice } from "../../../ipc-contract";
import { chooseTheme, readSavedTheme } from "../theme";

const THEME_LABELS: Record<ThemeChoice, string> = { light: "Light", dark: "Dark", system: "System" };

export function ThemeSelect() {
  const [choice, setChoice] = useState(readSavedTheme);
  const changeTheme = (value: string) => {
    if (!isThemeChoice(value)) return;
    setChoice(value);
    chooseTheme(value);
  };

  return (
    <select className="theme-select" data-testid="theme-select" aria-label="Theme" value={choice} onChange={(event) => changeTheme(event.target.value)}>
      {THEME_CHOICES.map((theme) => (
        <option key={theme} value={theme}>
          {THEME_LABELS[theme]}
        </option>
      ))}
    </select>
  );
}
