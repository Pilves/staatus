import { ageAt } from '../../../lib/people/age';
import { hasDailyRest } from './daily-rest';
import type { JurisdictionRules, MinorBracket, MinorRules } from './jurisdiction';
import { type Interval, HOUR_MS, hoursWithin, overlaps } from './interval';
import { fromLocal, localDates } from './zoned';

const WEEK_MS = 7 * 24 * HOUR_MS;

/** The two things the minors table is read by; nothing else about the person. */
export type MinorProfile = {
  dateOfBirth: string | null;
  /** Still subject to compulsory education — the strictest caps and 20:00. */
  compulsoryEducation: boolean;
};

/**
 * `employee.is_minor` is the authoritative flag, but a stored date of birth
 * decides too: a flag set at hire is stale the day the person turns 18, and the
 * safe direction of that staleness is to keep treating them as a minor only
 * while the date of birth agrees.
 */
export function isMinorAt(
  isMinorFlag: boolean,
  dateOfBirth: string | null,
  at: Date,
): boolean {
  const age = ageAt(dateOfBirth, at);
  return age === null ? isMinorFlag : age < 18;
}

/**
 * The bracket binding this minor on the day of the shift (§43).
 *
 * An unknown age takes the strictest bracket: an employer who records someone
 * as a minor without a date of birth gets the tightest schedule rather than
 * the loosest, and filling the date in is what relaxes it. Under 15 the
 * compulsory-education brackets apply whatever the flag says, because nobody
 * that age has finished compulsory education — the flag only decides for the
 * 15-to-17-year-olds, where both answers are real.
 */
export function minorBracket(
  rules: MinorRules,
  dateOfBirth: string | null,
  compulsoryEducation: boolean,
  at: Date,
): MinorBracket {
  const age = ageAt(dateOfBirth, at);
  if (age === null || age < 13) return rules.brackets.under13;
  if (age < 15 || compulsoryEducation) return rules.brackets.compulsoryEducation;
  if (age === 15) return rules.brackets.age15;
  return rules.brackets.age16to17;
}

/** True when `date` (`YYYY-MM-DD`) falls in a school holiday. */
export const isSchoolHoliday = (date: string, rules: MinorRules): boolean =>
  rules.schoolHolidays.some((range) => date >= range.start && date <= range.end);

/**
 * §3.3 "Minors" / §3.4 filter 3: night-work restriction, daily and weekly hour
 * caps and the minor's longer daily rest, all read from the bracket the
 * employee's age and school status select (§43, §49, §51). `existing` is every
 * interval the employee already works, across all locations.
 *
 * The bracket is fixed at the shift's start; a birthday mid-shift does not
 * relax the rule that was in force when the shift began.
 */
export function minorRulesAllow(
  candidate: Interval,
  existing: Interval[],
  profile: MinorProfile,
  rules: JurisdictionRules,
  timeZone: string,
): boolean {
  const bracket = minorBracket(
    rules.minor,
    profile.dateOfBirth,
    profile.compulsoryEducation,
    candidate.start,
  );
  const caps = (date: string) =>
    bracket.term && !isSchoolHoliday(date, rules.minor) ? bracket.term : bracket.max;

  // Night work: no part of the shift may fall in the restricted night window
  // of any local date it touches.
  for (const date of localDates(
    new Date(candidate.start.getTime() - 24 * HOUR_MS),
    candidate.end,
    timeZone,
  )) {
    const night: Interval = {
      start: fromLocal(date, bracket.nightCutoffHour * 60, timeZone),
      end: fromLocal(date, (24 + rules.minor.nightStartHour) * 60, timeZone),
    };
    if (overlaps(candidate, night)) return false;
  }

  // Daily cap, per local calendar date the shift touches, under that date's
  // own school-term or holiday limit.
  for (const date of localDates(candidate.start, candidate.end, timeZone)) {
    const day: Interval = {
      start: fromLocal(date, 0, timeZone),
      end: fromLocal(date, 24 * 60, timeZone),
    };
    const worked = [candidate, ...existing].reduce((sum, i) => sum + hoursWithin(i, day), 0);
    if (worked > caps(date).daily) return false;
  }

  // Weekly cap over the rolling 7-day window ending at the shift's end. A
  // window can straddle the end of term, and the hours in it are one pool, so
  // it takes the strictest cap of any date it covers rather than picking one
  // date's — the week a holiday starts stays on the term cap, and no week is
  // ever counted against a limit that does not apply to part of it. A
  // deliberate reading: §43 does not say which cap governs a split week.
  const week: Interval = {
    start: new Date(candidate.end.getTime() - WEEK_MS),
    end: candidate.end,
  };
  // The cap is one of two numbers and the date walk that picks between them
  // costs more than the sum it guards, so the sum goes first: above the looser
  // number the answer is no whatever the calendar says, at or below the
  // stricter one it is yes, and only in between does the walk decide anything.
  // On a bracket with no `term` row the two numbers are the same and the walk
  // never runs at all.
  const weekly = [candidate, ...existing].reduce((sum, i) => sum + hoursWithin(i, week), 0);
  const termWeekly = bracket.term?.weekly ?? bracket.max.weekly;
  if (weekly > Math.max(termWeekly, bracket.max.weekly)) return false;
  if (weekly > Math.min(termWeekly, bracket.max.weekly)) {
    const weeklyCap = localDates(week.start, week.end, timeZone).reduce(
      (strictest, date) => Math.min(strictest, caps(date).weekly),
      Infinity,
    );
    if (weekly > weeklyCap) return false;
  }

  // A minor's daily rest is longer than the 11 hours §3.4 filter 4 already
  // applied, so the stricter figure is checked here rather than by widening
  // that filter for everyone.
  return hasDailyRest(candidate, existing, bracket.minDailyRestHours);
}

export { ageAt };

/**
 * The most a person may work over `dates` (local `YYYY-MM-DD`, the accounting
 * window), for display beside the hours they have: each day carries a
 * seventh of the weekly cap in force that day. That is the agreed
 * `max_weekly_hours` and, on a day the person is a minor, the lesser of it and
 * their bracket's weekly cap for that date (§43), school term or holiday. So a
 * minor's contract of 80 h a week never reads as 80 h a week. Null when some
 * day has no cap at all (an adult without an agreed maximum).
 *
 * A summary, not a rule: the generator and the report still judge a minor by
 * the rolling seven days of `minorRulesAllow`, which this sum cannot replace.
 */
export function accountingCapHours(
  person: MinorProfile & { isMinor: boolean; maxWeeklyHours: number | null },
  rules: JurisdictionRules,
  dates: string[],
  timeZone: string,
): number | null {
  let total = 0;
  for (const date of dates) {
    const at = fromLocal(date, 0, timeZone);
    let weekly = person.maxWeeklyHours ?? Infinity;
    if (isMinorAt(person.isMinor, person.dateOfBirth, at)) {
      const bracket = minorBracket(rules.minor, person.dateOfBirth, person.compulsoryEducation, at);
      const caps = bracket.term && !isSchoolHoliday(date, rules.minor) ? bracket.term : bracket.max;
      weekly = Math.min(weekly, caps.weekly);
    }
    if (weekly === Infinity) return null;
    total += weekly / 7;
  }
  return Math.round(total * 100) / 100;
}
