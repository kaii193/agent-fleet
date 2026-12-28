import { useEffect, useRef } from "react";
import type { Task, TaskCardNote } from "@agent-fleet/shared";
import { AskedCardNotes } from "./asked-card-notes";
import type { BoardContext } from "./board-groups";
import { missingCardNoteOf, needsYouCardOf } from "./needs-you-card";

export type SummarizeCard = (taskId: string, note: TaskCardNote) => Promise<boolean>;

export function useCardSummaries(tasks: readonly Task[], board: BoardContext, isConnected: boolean, summarizeCard: SummarizeCard): void {
  const asked = useRef(new AskedCardNotes());

  useEffect(() => {
    if (!isConnected) {
      asked.current.clear();
      return;
    }
    if (!board.pullRequests) return;
    for (const task of tasks) {
      const card = needsYouCardOf(task, board);
      const note = card && missingCardNoteOf(task, card);
      const entry = note && asked.current.ask(task.id, note, board.now);
      if (!entry) continue;
      void summarizeCard(task.id, entry.note).then((isAccepted) => {
        if (!isAccepted) asked.current.refuse(entry, new Date());
      });
    }
  }, [tasks, board, isConnected, summarizeCard]);
}
