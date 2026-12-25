import { useEffect, useRef } from "react";
import { isSameCardNote, type Task, type TaskCardNote } from "@agent-fleet/shared";
import type { BoardContext } from "./board-groups";
import { missingCardNoteOf, needsYouCardOf } from "./needs-you-card";

export type SummarizeCard = (taskId: string, note: TaskCardNote) => void;

export function useCardSummaries(tasks: readonly Task[], board: BoardContext, summarizeCard: SummarizeCard): void {
  const asked = useRef(new Map<string, TaskCardNote>());

  useEffect(() => {
    if (!board.pullRequests) return;
    for (const task of tasks) {
      const card = needsYouCardOf(task, board);
      const note = card && missingCardNoteOf(task, card);
      const lastAsked = asked.current.get(task.id);
      if (!note || (lastAsked && isSameCardNote(lastAsked, note))) continue;
      asked.current.set(task.id, note);
      summarizeCard(task.id, note);
    }
  }, [tasks, board, summarizeCard]);
}
