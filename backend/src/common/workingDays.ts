const DAY_MS = 86_400_000;

/**
 * Number of working days (Monday-Friday) between two ISO dates, inclusive.
 * Public holidays and half days are intentionally ignored (per assignment scope).
 * Uses UTC arithmetic on date-only strings so the server timezone can't shift days.
 */
export function countWorkingDays(start: string, end: string): number {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return 0;

  const totalDays = Math.round((e - s) / DAY_MS) + 1;
  const fullWeeks = Math.floor(totalDays / 7);
  let count = fullWeeks * 5;

  // Walk the remaining (< 7) days individually.
  const startDow = new Date(s).getUTCDay();
  for (let i = 0; i < totalDays % 7; i++) {
    const dow = (startDow + fullWeeks * 7 + i) % 7;
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}
