import { describe, expect, it } from "vitest";
import { groupSetupTodos, type TaskCardNote } from "@agent-fleet/shared";
import conflicted from "../../../../daemon/test/run-processes.test.ts?raw";
import { AskedCardNotes } from "./asked-card-notes";
import { BOARD_COLUMNS } from "./board-groups";
import tasksView from "./components/TasksView.tsx?raw";

const NOW = new Date("2026-12-28T08:00:00.000Z");
const CONFLICT_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})/m;

describe("the file that was in conflict", () => {
  it("has no conflict marker left", () => {
    expect(conflicted).not.toMatch(CONFLICT_MARKER);
  });

  it("keeps the run id of the pull request and the orphan of master", () => {
    expect(conflicted).toContain("run-${randomUUID()}");
    expect(conflicted).toContain("The scan covers the whole machine");
    expect(conflicted).toContain("const orphan = await leaveOrphanOf(runId)");
    expect(conflicted).toContain("await orphan.ended");
    expect(conflicted).not.toContain("orphanPid");
  });
});

describe("what the pull request changed", () => {
  it("counts two works that differ only by their id as two", () => {
    expect(groupSetupTodos(["Revert commit cce6bc0 trên server staging", "Revert commit d5e1a22 trên server staging"])).toEqual([[0], [1]]);
  });

  it("still counts one work named with and without its task as one", () => {
    expect(groupSetupTodos(["Mở cổng 8443", "Mở cổng 8443 (task 0877daed-9635-45a5-bfa8-3d8318f9cfc4)"])).toEqual([[0, 1]]);
  });

  it("asks for a card summary again after the connection was lost", () => {
    const note: TaskCardNote = { kind: "stopped", items: ["a"] };
    const asked = new AskedCardNotes();
    expect(asked.ask("t-1", note, NOW)).not.toBeNull();
    expect(asked.ask("t-1", note, NOW)).toBeNull();
    asked.clear();
    expect(asked.ask("t-1", note, NOW)).not.toBeNull();
  });
});

describe("what master changed", () => {
  it("explains every column and every group", () => {
    for (const { info, groups } of BOARD_COLUMNS) {
      expect(info.meaning).toMatch(/\S/);
      expect(info.action).toMatch(/\S/);
      for (const group of groups) expect(group.info).toMatch(/\S/);
    }
  });
});

describe("the board both sides changed", () => {
  it("passes the connection to the card summaries and shows the column explanation", () => {
    expect(tasksView).toContain("useCardSummaries(tasks, board, isConnected, onSummarizeCard)");
    expect(tasksView).toContain("<ColumnInfo");
  });
});
