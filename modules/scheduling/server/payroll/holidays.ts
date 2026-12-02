/**
 * Public holidays per jurisdiction (`business.jurisdiction`), by year, each
 * date under a key that names the holiday. Static on purpose (payroll.md
 * §3.3): the movable ones follow Easter and the lists change only by statute,
 * so a table a person reads is safer than a calendar library nobody reviews.
 *
 * Update each autumn: add the next year's row for every jurisdiction and check
 * it against the source named on that jurisdiction. A period touching a year
 * missing here is refused with `holidays_unknown` rather than computed as if
 * the year had no holidays. `tests/payroll-hours.test.ts` recomputes the
 * Easter-dependent dates and Koningsdag independently.
 */
export const PUBLIC_HOLIDAYS: Record<string, Record<number, Readonly<Record<string, string>>>> = {
  // Estonia: riigipühad, Pühade ja tähtpäevade seadus §2; check against riigiteataja.ee.
  ET: {
    2026: {
      new_year: '2026-01-01', independence_day: '2026-02-24', good_friday: '2026-04-03', easter_sunday: '2026-04-05',
      spring_day: '2026-05-01', pentecost: '2026-05-24', victory_day: '2026-06-23', midsummer_day: '2026-06-24',
      restoration_day: '2026-08-20', christmas_eve: '2026-12-24', christmas_day: '2026-12-25', boxing_day: '2026-12-26',
    },
    2027: {
      new_year: '2027-01-01', independence_day: '2027-02-24', good_friday: '2027-03-26', easter_sunday: '2027-03-28',
      spring_day: '2027-05-01', pentecost: '2027-05-16', victory_day: '2027-06-23', midsummer_day: '2027-06-24',
      restoration_day: '2027-08-20', christmas_eve: '2027-12-24', christmas_day: '2027-12-25', boxing_day: '2027-12-26',
    },
  },
  // The Netherlands: the official holidays as rijksoverheid.nl lists them
  // ("Officiële feestdagen"; 2026 and 2027 checked against that page). No
  // statute makes any of them a day off or a paid one — "Er is geen wet die
  // heeft vastgelegd dat bepaalde feestdagen vrije dagen zijn voor
  // werknemers" — so which count is the contract's or the CAO's to say
  // (verify with an accountant). Algemene termijnenwet art. 3 names the same
  // days for deadlines only. Koningsdag is 27 April, moved to the Saturday
  // before when the 27th is a Sunday (Besluit van 30 januari 2013, Stcrt.
  // 2013, 4075, and its nota van toelichting): 26 April 2025.
  NL: {
    2025: {
      new_year: '2025-01-01', good_friday: '2025-04-18', easter_sunday: '2025-04-20', easter_monday: '2025-04-21',
      kings_day: '2025-04-26', liberation_day: '2025-05-05', ascension_day: '2025-05-29', pentecost: '2025-06-08',
      whit_monday: '2025-06-09', christmas_day: '2025-12-25', boxing_day: '2025-12-26',
    },
    2026: {
      new_year: '2026-01-01', good_friday: '2026-04-03', easter_sunday: '2026-04-05', easter_monday: '2026-04-06',
      kings_day: '2026-04-27', liberation_day: '2026-05-05', ascension_day: '2026-05-14', pentecost: '2026-05-24',
      whit_monday: '2026-05-25', christmas_day: '2026-12-25', boxing_day: '2026-12-26',
    },
    2027: {
      new_year: '2027-01-01', good_friday: '2027-03-26', easter_sunday: '2027-03-28', easter_monday: '2027-03-29',
      kings_day: '2027-04-27', liberation_day: '2027-05-05', ascension_day: '2027-05-06', pentecost: '2027-05-16',
      whit_monday: '2027-05-17', christmas_day: '2027-12-25', boxing_day: '2027-12-26',
    },
  },
};

/**
 * TLS §53(1): the working day immediately before New Year's Day, Independence
 * Day, Victory Day and Christmas Eve is three hours shorter. Only when that
 * calendar day is itself a working day (verify with an accountant). Month and
 * day, because these holidays never move and the day before New Year's Day
 * belongs to the previous year's row. No other jurisdiction has the rule.
 */
const SHORTENED_BEFORE: Record<string, readonly string[]> = {
  ET: ['01-01', '02-24', '06-23', '12-24'],
};

/** What the payroll arithmetic asks about the calendar of one jurisdiction. */
export type HolidayCalendar = {
  /** Whether the table has a row for `year`. */
  covers: (year: number) => boolean;
  isPublicHoliday: (date: string) => boolean;
  /** Monday–Friday and not a public holiday: a day the agreed hours fall on. */
  isWorkingDay: (date: string) => boolean;
  /** A working day whose next calendar day is one of the §53 holidays. */
  isShortenedDay: (date: string) => boolean;
};

const nextDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Every holiday key `jurisdiction` has, in calendar order of its first covered year. */
export function holidayKeys(jurisdiction: string): string[] {
  if (!Object.hasOwn(PUBLIC_HOLIDAYS, jurisdiction)) return [];
  return [...new Set(Object.values(PUBLIC_HOLIDAYS[jurisdiction]).flatMap((year) =>
    Object.entries(year).sort(([, a], [, b]) => a.localeCompare(b)).map(([key]) => key)))];
}

/**
 * The public holidays of `jurisdiction` from `from` to `to` (inclusive
 * `YYYY-MM-DD`), in date order, each under its key. A year the table lacks has
 * none: a calendar shows no mark rather than a guess, where payroll refuses.
 */
export function holidaysBetween(jurisdiction: string, from: string, to: string): { date: string; key: string }[] {
  if (!Object.hasOwn(PUBLIC_HOLIDAYS, jurisdiction)) return [];
  return Object.values(PUBLIC_HOLIDAYS[jurisdiction])
    .flatMap((year) => Object.entries(year).map(([key, date]) => ({ date, key })))
    .filter(({ date }) => date >= from && date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** The §53 shortened days from `from` to `to`, inclusive, in the years the table covers. */
export function shortenedDaysBetween(jurisdiction: string, from: string, to: string): string[] {
  const calendar = holidayCalendar(jurisdiction);
  const days: string[] = [];
  for (let date = from; calendar && date <= to; date = nextDay(date)) {
    if (calendar.covers(Number(date.slice(0, 4))) && calendar.isShortenedDay(date)) days.push(date);
  }
  return days;
}

/**
 * The calendar of `jurisdiction`, or null when it has no holiday table.
 * `excluded` names the holidays a pay policy does not count (ADR 0035): they
 * are neither holiday hours nor taken out of the agreed hours. The §53
 * shortening follows the statute, not the policy.
 */
export function holidayCalendar(jurisdiction: string, excluded: readonly string[] = []): HolidayCalendar | null {
  if (!Object.hasOwn(PUBLIC_HOLIDAYS, jurisdiction)) return null;
  const years = PUBLIC_HOLIDAYS[jurisdiction];
  const holidays = new Set(Object.values(years).flatMap((year) =>
    Object.entries(year).filter(([key]) => !excluded.includes(key)).map(([, date]) => date)));
  const shortening = SHORTENED_BEFORE[jurisdiction] ?? [];
  const isPublicHoliday = (date: string) => holidays.has(date);
  const isWorkingDay = (date: string) => {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    return weekday >= 1 && weekday <= 5 && !isPublicHoliday(date);
  };
  return {
    covers: (year) => year in years,
    isPublicHoliday,
    isWorkingDay,
    isShortenedDay: (date) => isWorkingDay(date) && shortening.includes(nextDay(date).slice(5)),
  };
}
