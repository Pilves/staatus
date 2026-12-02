// Building an Intl formatter costs far more than formatting with one, and
// these helpers run per row and per cell on the server and in the browser.
// One instance per locale and options is kept and reused;
// the keys are bounded by the locales, option shapes and tenant zones in use.
const formatters = new Map<string, Intl.DateTimeFormat>();
function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = formatters.get(key);
  if (!format) formatters.set(key, (format = new Intl.DateTimeFormat(locale, options)));
  return format;
}

// Stored dates are ISO `YYYY-MM-DD` calendar days with no zone. Formatting them
// in UTC keeps the day the one written down, whatever zone the server runs in.
const dayOptions: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' };
// English reads day-first like Estonian (`25 Sep – 1 Oct 2026`), not US M/D/Y.
// en-GB gives that order; its "Sept" is swapped for the "Sep" every other
// English label in the product prints.
const englishDayOptions: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };

/** An inclusive range of ISO days in the locale's own date form: ET `28.09.2026–11.10.2026`, EN `28 Sep – 11 Oct 2026`. */
export function formatDateRange(locale: string, start: string, end: string): string {
  const [from, to] = [new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`)];
  if (locale !== 'en') return dateTimeFormat(locale, dayOptions).formatRange(from, to);
  return dateTimeFormat('en-GB', englishDayOptions).formatRange(from, to).replace(/\bSept\b/g, 'Sep');
}

/**
 * One ISO day as a date, not a day label: ET always `01.10.2026`, the form
 * `formatDateRange` prints, so Estonian dates read alike across screens;
 * English keeps the caller's shape (`1 Oct 2026` by default).
 */
export function formatDay(locale: string, day: string, english: Intl.DateTimeFormatOptions = englishDayOptions): string {
  const at = new Date(`${day}T00:00:00Z`);
  if (locale !== 'en') return dateTimeFormat(locale, dayOptions).format(at);
  return dateTimeFormat('en-GB', { ...english, timeZone: 'UTC' }).format(at).replace(/\bSept\b/g, 'Sep');
}

/**
 * A day label (`Tue 29 Sep`, `Tuesday 29 September 2026`) that reads like
 * `formatDateRange` beside it: English day-first through en-GB, never the US
 * month-first form, and its "Sept" printed "Sep".
 */
export function dayFormat(locale: string, options: Intl.DateTimeFormatOptions): { format: (at: Date) => string; formatRange: (from: Date, to: Date) => string } {
  const format = dateTimeFormat(locale === 'en' ? 'en-GB' : locale, options);
  return {
    format: (at: Date) => format.format(at).replace(/\bSept\b/g, 'Sep'),
    formatRange: (from: Date, to: Date) => format.formatRange(from, to).replace(/\bSept\b/g, 'Sep'),
  };
}

/**
 * Clock times, 24-hour in every locale, in the tenant's zone. The zone is the
 * business's (`tenantTimeZone`), never the server's or the phone's, so a
 * working-time record reads the same for everyone.
 */
export function timeFormat(locale: string, timeZone: string): Intl.DateTimeFormat {
  return dateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
}

const HOUR_MS = 3_600_000;

/**
 * How far off a start is, in the locale's own words: minutes under an hour,
 * hours under twelve, then calendar days in the tenant's zone ("tomorrow",
 * "in 3 days"), so a shift tomorrow morning is not "in 1 day" at 20 hours.
 * Null once it has started.
 */
export function relativeStart(locale: string, startsAt: Date, now: Date, timeZone: string): string | null {
  const ms = startsAt.getTime() - now.getTime();
  if (ms <= 0) return null;
  const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (ms < HOUR_MS) return words.format(Math.max(1, Math.ceil(ms / 60_000)), 'minute');
  if (ms < 12 * HOUR_MS) return words.format(Math.round(ms / HOUR_MS), 'hour');
  const localDay = (at: Date) => Date.parse(`${dateTimeFormat('en-CA', { timeZone }).format(at)}T00:00:00Z`);
  return words.format(Math.round((localDay(startsAt) - localDay(now)) / (24 * HOUR_MS)), 'day');
}

// Estonian dates in running text take the month in the adessive ("29. septembril").
const estonianMonthsAdessive = ['jaanuaril', 'veebruaril', 'märtsil', 'aprillil', 'mail', 'juunil', 'juulil', 'augustil', 'septembril', 'oktoobril', 'novembril', 'detsembril'];

/**
 * A moment as a sentence reads it, in the caller's `timeZone` — always passed,
 * never defaulted (ADR 0033): ET `29. septembril 2026 kell 14.55`, EN
 * `29 September 2026 at 14:55`.
 */
export function formatMoment(locale: string, at: Date, timeZone: string): string {
  if (locale !== 'et') {
    return dateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at);
  }
  const parts = Object.fromEntries(dateTimeFormat('en-GB', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
    .formatToParts(at).map(({ type, value }) => [type, value]));
  return `${Number(parts.day)}. ${estonianMonthsAdessive[Number(parts.month) - 1]} ${parts.year} kell ${parts.hour}.${parts.minute}`;
}
