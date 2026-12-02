const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RECENT_MS = 48 * HOUR_MS;

/**
 * How long ago a notification arrived, as the inbox row shows it: "13 min
 * ago" or "2 hr ago" inside the last 48 hours, the short date beyond, in the
 * tenant's zone. An age keeps changing, so it is never the full timestamp.
 */
export function relativeAge(locale: string, at: Date, now: Date, timeZone: string): string {
  const ms = Math.max(0, now.getTime() - at.getTime());
  if (ms < RECENT_MS) {
    const words = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' });
    if (ms < HOUR_MS) return words.format(-Math.max(1, Math.round(ms / MINUTE_MS)), 'minute');
    return words.format(-Math.round(ms / HOUR_MS), 'hour');
  }
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone }).format(at);
}
