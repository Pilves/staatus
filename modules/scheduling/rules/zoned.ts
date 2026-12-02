/**
 * Wall-clock conversions for the availability template and the minor night
 * cutoff, which are written in local time while shifts are absolute
 * (`TSTZRANGE`). `Intl` carries the tz database, so no dependency is needed
 * and every tenant zone's DST transitions are handled by the platform.
 */
const MINUTE_MS = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export type LocalParts = {
  /** `YYYY-MM-DD` in `timeZone`. */
  date: string;
  /** Minutes since local midnight. */
  minutes: number;
  /** ISO-8601 weekday, 1 = Monday … 7 = Sunday, matching the schema. */
  weekday: number;
};

function parts(at: Date, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(at)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out;
}

export function localParts(at: Date, timeZone: string): LocalParts {
  const p = parts(at, timeZone);
  const date = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  // Weekday of the *local* calendar date, read back as UTC so the host zone
  // cannot shift it.
  const weekdayIndex = new Date(`${date}T00:00:00Z`).getUTCDay();
  return {
    date,
    minutes: p.hour * 60 + p.minute,
    weekday: weekdayIndex === 0 ? 7 : weekdayIndex,
  };
}

/** Offset of `timeZone` at instant `t`, in milliseconds east of UTC. */
function offsetMs(t: number, timeZone: string): number {
  const p = parts(new Date(t), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  // Seconds are not formatted, so compare on the minute boundary.
  return asUtc - Math.floor(t / MINUTE_MS) * MINUTE_MS;
}

/**
 * Instant for `minutes` past midnight on local date `date`. Two passes so a
 * DST transition inside the day resolves to the correct offset. A wall-clock
 * time that a spring-forward skips resolves to the instant the clock jumps to.
 */
export function fromLocal(date: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d) + minutes * MINUTE_MS;
  const first = wall - offsetMs(wall, timeZone);
  const second = wall - offsetMs(first, timeZone);
  return new Date(second);
}

/** Every local date the interval touches, in order. */
export function localDates(
  start: Date,
  end: Date,
  timeZone: string,
): string[] {
  const first = localParts(start, timeZone).date;
  // Half-open: an interval ending exactly at midnight does not touch that day.
  const last = localParts(new Date(Math.max(end.getTime() - 1, start.getTime())), timeZone).date;
  const dates: string[] = [];
  let cursor = new Date(`${first}T00:00:00Z`);
  const lastMs = new Date(`${last}T00:00:00Z`).getTime();
  while (cursor.getTime() <= lastMs) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 24 * 60 * MINUTE_MS);
  }
  return dates;
}

/**
 * An instant on the business's wall clock (ADR 0033). Outputs carry it next to
 * the UTC instant because every model the assistant was tried on printed the
 * instants as local times, hours off; nothing should have to convert.
 */
export function wallClock(at: Date | string | number, timeZone: string) {
  const { date, minutes } = localParts(new Date(at), timeZone);
  return { date, time: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` };
}
export const localRange = (start: Date | string | number, end: Date | string | number, timeZone: string) => {
  const from = wallClock(start, timeZone);
  return { date: from.date, startLocal: from.time, endLocal: wallClock(end, timeZone).time };
};
export const shiftLocal = (startsAt: string, endsAt: string, timeZone: string) => {
  const { date, startLocal, endLocal } = localRange(startsAt, endsAt, timeZone);
  return { date, startsLocal: startLocal, endsLocal: endLocal };
};
