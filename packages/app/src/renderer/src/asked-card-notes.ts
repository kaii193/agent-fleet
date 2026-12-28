import { isSameCardNote, type TaskCardNote } from "@agent-fleet/shared";

export interface AskedCardNote {
  readonly note: TaskCardNote;
  refusedAt: Date | null;
}

export class AskedCardNotes {
  private readonly entries = new Map<string, AskedCardNote>();

  ask(taskId: string, note: TaskCardNote, now: Date): AskedCardNote | null {
    const last = this.entries.get(taskId);
    const canAskAgain = !last || !isSameCardNote(last.note, note) || (last.refusedAt !== null && now > last.refusedAt);
    if (!canAskAgain) return null;
    const entry: AskedCardNote = { note, refusedAt: null };
    this.entries.set(taskId, entry);
    return entry;
  }

  refuse(entry: AskedCardNote, at: Date): void {
    entry.refusedAt = at;
  }

  clear(): void {
    this.entries.clear();
  }
}
