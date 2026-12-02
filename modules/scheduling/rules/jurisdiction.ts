/**
 * Labour-law limits per jurisdiction (the project documentation §3.3).
 * A plain config object selected by `business.jurisdiction`, deliberately not a
 * rule engine.
 */
export type JurisdictionRules = {
  /** §3.3 "Daily rest". */
  minDailyRestHours: number;
  /** §3.3 "Weekly rest", rolling 7-day window. */
  minWeeklyRestHours: number;
  /**
   * Töölepingu seadus §52(2): where summed working time (tööaja summeerimine)
   * is agreed, the minimum weekly rest may be reduced to 36 consecutive hours,
   * provided the accounting-period average still reaches 48 h.
   *
   * Null means the exception does not exist in this jurisdiction and the
   * standard `minWeeklyRestHours` always applies — the safe default for a
   * jurisdiction where it has not been verified. Where it is non-null, it is
   * not applied unconditionally: it only takes effect for an employee whose
   * contract has `summed_working_time` set, and only when the accounting-
   * period average rest still clears `minWeeklyRestHours`. Both conditions are
   * `weeklyRestMinimum`'s job, in `rules/weekly-rest.ts` — this field is data
   * only, per the file's own contract (the project documentation §3.3).
   */
  summedWorkingTimeWeeklyRestHours: number | null;
  /** §3.3 "Minors", applied by `rules/minor.ts`. */
  minor: MinorRules;
  /** §3.3 "Night workers", applied by `rules/night-work.ts`. */
  nightWork: NightWorkRules;
  /** §3.3 "Breaks", applied by `rules/breaks.ts`. */
  breaks: BreakRules;
};

/**
 * Töölepingu seadus § 47: working time of more than `afterMinutes` in a shift
 * needs a break of at least `minMinutes`. Read by the compliance report only.
 */
export type BreakRules = { afterMinutes: number; minMinutes: number };

/**
 * Töölepingu seadus § 45 (night time) and § 50 (night workers), read by
 * `rules/night-work.ts`: the local hours that are night, how much of a day's
 * work at night makes a night worker, and the average a night worker may not
 * exceed per 24 hours over seven days.
 */
export type NightWorkRules = {
  nightStartHour: number;
  nightEndHour: number;
  nightWorkerDailyNightHours: number;
  averageDailyHours: number;
};

/** Local calendar dates, inclusive at both ends. */
type DateRange = { start: string; end: string };

/**
 * One row of the minors table. The rows are named for the ages they cover, and
 * `minorBracket` in `rules/minor.ts` is the single place that maps an age on
 * the day of the shift plus the compulsory-education flag onto one of them. A
 * jurisdiction whose age boundaries differ from Estonia's would need those
 * boundaries in the data; none does yet.
 */
export type MinorBracket = {
  /** Minors may not work at or after this local hour. */
  nightCutoffHour: number;
  /** §43(4): the cap that binds whatever the calendar says. */
  max: { daily: number; weekly: number };
  /**
   * §43(4^1): the tighter cap that binds only while school is in session, and
   * only for a minor in compulsory education. Absent on the brackets the
   * statute leaves on one cap all year, so "no school-term rule here" is
   * stated rather than spelled as a second copy of `max`.
   */
  term?: { daily: number; weekly: number };
  /**
   * Consecutive rest per 24 hours, always longer than the adult
   * `minDailyRestHours`. §51 states it as its own figure and it is not derived
   * from `max`: outside the youngest row it is the stricter of the two, so a
   * minor may reach `max.daily` in one shift but cannot split it across a day.
   * Enforced in `rules/minor.ts` on top of the general daily-rest filter, so a
   * minor is held to whichever is stricter without the generator having to
   * know which.
   */
  minDailyRestHours: number;
};

export type MinorRules = {
  /** Minors may not work before this local hour; one boundary for every row. */
  nightStartHour: number;
  brackets: {
    /** Under 13: always subject to compulsory education, whatever the flag. */
    under13: MinorBracket;
    /** 13-14, or any minor still in compulsory education. */
    compulsoryEducation: MinorBracket;
    /** 15, no longer in compulsory education. */
    age15: MinorBracket;
    /** 16-17, no longer in compulsory education. */
    age16to17: MinorBracket;
  };
  /**
   * School holidays, so a summer job is not capped at the school-term hours.
   * A date outside every range counts as school term — the stricter reading —
   * which is also what a stale list degrades to. Extend it when the ministry
   * publishes the next school year; `tests/rules.test.ts` has a horizon guard
   * that fails when the table runs out within `current year + 3`, so rotting
   * silently is not possible.
   */
  schoolHolidays: DateRange[];
};

const ET_MINOR_RULES: MinorRules = {
  // Töölepingu seadus §43 (caps), §49 (night work), §51 (daily rest).
  nightStartHour: 6,
  brackets: {
    under13: {
      nightCutoffHour: 20,
      max: { daily: 3, weekly: 15 },
      term: { daily: 2, weekly: 12 },
      minDailyRestHours: 21,
    },
    compulsoryEducation: {
      nightCutoffHour: 20,
      max: { daily: 7, weekly: 35 },
      term: { daily: 2, weekly: 12 },
      minDailyRestHours: 20,
    },
    // Out of compulsory education, so §43(4^1) adds nothing and no `term` row
    // exists: one cap, all year.
    age15: {
      nightCutoffHour: 22,
      max: { daily: 8, weekly: 40 },
      minDailyRestHours: 18,
    },
    age16to17: {
      nightCutoffHour: 22,
      max: { daily: 8, weekly: 40 },
      minDailyRestHours: 17,
    },
  },
  // Haridus- ja Teadusministeerium published school-year calendars.
  // Covers 2025/2026, 2026/2027, 2027/2028, and 2028/2029 school years.
  // The horizon-guard test in rules.test.ts fails when this table runs out
  // within current year + 3 — extend it when the ministry publishes the next
  // school year (typically by spring of the preceding year).
  schoolHolidays: [
    // 2025/2026
    { start: '2025-10-20', end: '2025-10-26' },
    { start: '2025-12-22', end: '2026-01-04' },
    { start: '2026-02-23', end: '2026-03-01' },
    { start: '2026-04-13', end: '2026-04-19' },
    { start: '2026-06-10', end: '2026-08-31' },
    // 2026/2027
    { start: '2026-10-26', end: '2026-11-01' },
    { start: '2026-12-21', end: '2027-01-03' },
    { start: '2027-02-22', end: '2027-02-28' },
    { start: '2027-04-12', end: '2027-04-18' },
    { start: '2027-06-09', end: '2027-08-31' },
    // 2027/2028 — projected from ministry 5-week autumn/winter/spring pattern;
    // replace with official dates when published.
    { start: '2027-10-25', end: '2027-10-31' },
    { start: '2027-12-20', end: '2028-01-02' },
    { start: '2028-02-21', end: '2028-02-27' },
    { start: '2028-04-10', end: '2028-04-16' },
    { start: '2028-06-07', end: '2028-08-31' },
    // 2028/2029 — same projection basis; replace with official dates.
    { start: '2028-10-22', end: '2028-10-28' },
    { start: '2028-12-24', end: '2029-01-06' },
    { start: '2029-02-18', end: '2029-02-24' },
    { start: '2029-04-15', end: '2029-04-21' },
    { start: '2029-06-10', end: '2029-08-31' },
  ],
};

export const JURISDICTION_RULES: Record<string, JurisdictionRules> = {
  // Estonia — Töölepingu seadus §51 (daily rest), §52 (weekly rest),
  // §43 (minors). The first and reference implementation.
  ET: {
    minDailyRestHours: 11,
    minWeeklyRestHours: 48,
    summedWorkingTimeWeeklyRestHours: 36,
    minor: ET_MINOR_RULES,
    // § 45(2): night is 22:00–06:00; § 50(1): three night hours a day make a
    // night worker, held to eight hours per 24 on average over seven days.
    nightWork: { nightStartHour: 22, nightEndHour: 6, nightWorkerDailyNightHours: 3, averageDailyHours: 8 },
    // § 47(1): more than six hours of work in a day needs a break of at least 30 minutes.
    breaks: { afterMinutes: 360, minMinutes: 30 },
  },
  // FI removed: was a speculative placeholder sharing Estonian brackets with
  // no verified Finnish law. No tenant has jurisdiction = 'FI'; an unknown
  // jurisdiction is refused by getJurisdictionRules. Add FI back with
  // real Finnish law (Työaikalaki 872/2019) when a Finnish tenant is onboarded.
};

/**
 * A tenant whose jurisdiction has no rule set here. Applying another country's
 * labour law instead would pass a schedule as compliant against the wrong
 * limits, so generation and compliance refuse (ADR 0033).
 */
export class UnknownJurisdictionError extends Error {
  constructor(readonly jurisdiction: string) {
    super(`No labour-law rule set for jurisdiction ${JSON.stringify(jurisdiction)}`);
  }
}

export const isKnownJurisdiction = (j: string): boolean => Object.hasOwn(JURISDICTION_RULES, j);

export const getJurisdictionRules = (j: string): JurisdictionRules => {
  if (!isKnownJurisdiction(j)) throw new UnknownJurisdictionError(j);
  return JURISDICTION_RULES[j];
};
