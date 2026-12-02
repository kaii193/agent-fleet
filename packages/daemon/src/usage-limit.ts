const USAGE_LIMIT_PATTERN = /hit your .*limit|usage limit|limit reached|rate limit/i;
const RESET_TIME_PATTERN = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i;
const FALLBACK_WAIT_MS = 30 * 60 * 1000;
const RESET_BUFFER_MS = 60 * 1000;
const HOURS_PER_HALF_DAY = 12;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function isUsageLimitMessage(text: string): boolean {
  return USAGE_LIMIT_PATTERN.test(text);
}

export function usageLimitResetAt(text: string, now: Date): Date {
  const match = RESET_TIME_PATTERN.exec(text);
  if (!match) return new Date(now.getTime() + FALLBACK_WAIT_MS);
  const hour12 = Number(match[1]) % HOURS_PER_HALF_DAY;
  const hour = match[3]?.toLowerCase() === "pm" ? hour12 + HOURS_PER_HALF_DAY : hour12;
  const reset = new Date(now);
  reset.setHours(hour, Number(match[2] ?? 0), 0, 0);
  if (reset.getTime() <= now.getTime()) reset.setTime(reset.getTime() + MS_PER_DAY);
  return new Date(reset.getTime() + RESET_BUFFER_MS);
}
