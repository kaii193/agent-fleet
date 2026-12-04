export function headerOnly(message: string): string {
  return (message.split(/\r?\n/).find((line) => line.trim()) ?? message).trim();
}
