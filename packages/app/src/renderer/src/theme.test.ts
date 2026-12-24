import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, chooseTheme, readSavedTheme } from "./theme";

const THEME_KEY = "agent-fleet.theme";
const saved = new Map<string, string>();
const dataset: Record<string, string> = {};
const setWindowTheme = vi.fn();

beforeEach(() => {
  saved.clear();
  delete dataset["theme"];
  setWindowTheme.mockReset().mockResolvedValue({ ok: true, result: null });
  const localStorage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  vi.stubGlobal("window", { localStorage, agentFleet: { setWindowTheme } });
  vi.stubGlobal("document", { documentElement: { dataset } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readSavedTheme", () => {
  it("follows the system when nothing is saved", () => {
    expect(readSavedTheme()).toBe("system");
  });

  it("follows the system when the saved value is unknown", () => {
    saved.set(THEME_KEY, "purple");
    expect(readSavedTheme()).toBe("system");
  });

  it("follows the system when storage is blocked", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("blocked");
      },
    });
    expect(readSavedTheme()).toBe("system");
  });
});

describe("chooseTheme", () => {
  it("applies the choice to the page and the window frame, and remembers it", () => {
    chooseTheme("dark");
    expect(dataset["theme"]).toBe("dark");
    expect(setWindowTheme).toHaveBeenCalledWith("dark");
    expect(readSavedTheme()).toBe("dark");
  });
});

describe("applyTheme", () => {
  it.each([
    ["refuses", () => setWindowTheme.mockResolvedValue({ ok: false, error: "refused" })],
    ["fails", () => setWindowTheme.mockRejectedValue(new Error("no answer"))],
  ])("keeps the page on the choice and logs when the main process %s", async (_name, arrange) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    arrange();
    applyTheme("light");
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(dataset["theme"]).toBe("light");
  });
});
