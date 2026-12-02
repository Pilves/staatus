/** 24 hours in milliseconds. A fixed duration: across a daylight-saving change a local day is 23 or 25 hours. */
export const DAY_MS = 86_400_000;

/** Calendar-date arithmetic in UTC on `YYYY-MM-DD` strings: the date `days` days after `date`, or before it when negative. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
