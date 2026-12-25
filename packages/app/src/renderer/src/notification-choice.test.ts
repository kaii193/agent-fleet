import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readNotificationChoice, saveNotificationChoice } from "./notification-choice";

const NOTIFICATIONS_KEY = "agent-fleet.notifications";
const saved = new Map<string, string>();

beforeEach(() => {
  saved.clear();
  vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readNotificationChoice", () => {
  it("is on when nothing is saved", () => {
    expect(readNotificationChoice()).toBe(true);
  });

  it("is on when the saved value is unknown", () => {
    saved.set(NOTIFICATIONS_KEY, "maybe");
    expect(readNotificationChoice()).toBe(true);
  });

  it.each([true, false])("remembers %s", (areOn) => {
    saveNotificationChoice(areOn);
    expect(readNotificationChoice()).toBe(areOn);
  });
});
