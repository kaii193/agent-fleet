import { describe, expect, it } from "vitest";
import type { TaskCardNote } from "@agent-fleet/shared";
import { AskedCardNotes } from "./asked-card-notes";

const TICK = new Date("2026-12-28T08:00:00.000Z");
const REFUSED_AT = new Date("2026-12-28T08:00:01.000Z");
const NEXT_TICK = new Date("2026-12-28T08:00:15.000Z");
const noteOf = (item: string): TaskCardNote => ({ kind: "stopped", items: [item] });

describe("AskedCardNotes", () => {
  it("asks for a note once, however often the board is drawn", () => {
    const asked = new AskedCardNotes();
    expect(asked.ask("t-1", noteOf("a"), TICK)).not.toBeNull();
    expect(asked.ask("t-1", noteOf("a"), TICK)).toBeNull();
    expect(asked.ask("t-1", noteOf("a"), NEXT_TICK)).toBeNull();
    expect(asked.ask("t-2", noteOf("a"), NEXT_TICK)).not.toBeNull();
  });

  it("asks again when the note changes", () => {
    const asked = new AskedCardNotes();
    asked.ask("t-1", noteOf("a"), TICK);
    expect(asked.ask("t-1", noteOf("b"), TICK)).not.toBeNull();
  });

  it("asks again after it was cleared", () => {
    const asked = new AskedCardNotes();
    asked.ask("t-1", noteOf("a"), TICK);
    asked.clear();
    expect(asked.ask("t-1", noteOf("a"), TICK)).not.toBeNull();
  });

  it("asks for a refused note at the next clock tick, not before", () => {
    const asked = new AskedCardNotes();
    const entry = asked.ask("t-1", noteOf("a"), TICK);
    if (!entry) throw new Error("The first note was not asked");
    asked.refuse(entry, REFUSED_AT);
    expect(asked.ask("t-1", noteOf("a"), TICK)).toBeNull();
    expect(asked.ask("t-1", noteOf("a"), NEXT_TICK)).not.toBeNull();
    expect(asked.ask("t-1", noteOf("a"), NEXT_TICK)).toBeNull();
  });

  it("ignores a late refusal of a request from before it was cleared", () => {
    const asked = new AskedCardNotes();
    const oldEntry = asked.ask("t-1", noteOf("a"), TICK);
    if (!oldEntry) throw new Error("The first note was not asked");
    asked.clear();
    asked.ask("t-1", noteOf("a"), TICK);
    asked.refuse(oldEntry, REFUSED_AT);
    expect(asked.ask("t-1", noteOf("a"), NEXT_TICK)).toBeNull();
  });
});
