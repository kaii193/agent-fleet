const SETUP_WAITING_PATTERN = /^Waiting for a person to confirm \d+ setup item\(s\)$/;

const WAITING_FOR_MERGE_NOTE = "Waiting for a person to merge";

export function personWaitingNote(openSetupCount: number): string {
  return openSetupCount > 0 ? `Waiting for a person to confirm ${openSetupCount} setup item(s)` : WAITING_FOR_MERGE_NOTE;
}

export function noteForOpenSetup(note: string | null, openCount: number): string | null {
  const followsSetup = note === WAITING_FOR_MERGE_NOTE || (note !== null && SETUP_WAITING_PATTERN.test(note));
  return followsSetup ? personWaitingNote(openCount) : note;
}
