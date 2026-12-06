/** Return the reminder ordinal newly due since the user's configured baseline. */
export function reminderDue(completed: number, baseline: number, offered: number, interval: number): number | null {
  if (!Number.isSafeInteger(interval) || interval <= 0) return null;
  const ordinal = Math.floor(Math.max(0, completed - baseline) / interval);
  return ordinal > offered ? ordinal : null;
}
