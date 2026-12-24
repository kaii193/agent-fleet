export class UpdateError extends Error {
  override name = "UpdateError";
}

export class UpdateCancelledError extends Error {
  override name = "UpdateCancelledError";
}

export function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new UpdateCancelledError("The update was cancelled");
}
