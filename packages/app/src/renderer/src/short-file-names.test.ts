import { withShortFileNames } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";

describe("withShortFileNames", () => {
  it.each([
    ["src/a/b.ts", "b.ts"],
    ["`src/a/b.ts:42` passes", "`b.ts` passes"],
    ["C:\\x\\y.json", "y.json"],
    [".env", ".env"],
    ["Mở src/cart/total.ts:3-9 và docs/api/cart.md", "Mở total.ts và cart.md"],
    ["https://example.invalid/src/a/b.ts", "https://example.invalid/src/a/b.ts"],
    ["Node.js 24", "Node.js 24"],
  ])("turns %s into %s", (text, expected) => {
    expect(withShortFileNames(text)).toBe(expected);
  });
});
