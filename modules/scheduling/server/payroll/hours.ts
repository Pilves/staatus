import { fromLocal, localParts } from '../../rules/zoned';
import type { HolidayCalendar } from './holidays';
import type { HoursBasis } from '@/lib/people/hours-basis';
import { addDays } from '@/lib/dates';

// The payroll arithmetic (payroll.md §3). Pure: instants in, whole minutes and
// cents out, so every legal rule is pinned in `tests/payroll-hours.test.ts`
// without a database. Every rule here is marked "verify with an accountant" in
// the specification.

export type Interval = { start: Date; end: Date };

/** The two contract terms the overtime threshold depends on; the hours are a week's or a month's by `PayRules.hoursBasis`. */
export type Terms = { contractWeeklyHours: number | null; summedWorkingTime: boolean };

export type Hours = {
  totalMinutes: number;
  /** Worked inside the pay policy's night window, local time (22:00–06:00 in ET, TLS §99). A subset of the total. */
  nightMinutes: number;
  /** Worked on a public holiday the policy counts, local calendar date (TLS §45 in ET). A subset of the total. */
  holidayMinutes: number;
  /** Null when the agreed weekly hours are not recorded. */
  overtimeMinutes: number | null;
  /** The agreed working time for the period (tööaja norm); null like overtime. */
  agreedMinutes: number | null;
};

export type Pay = { baseCents: number; nightCents: number; holidayCents: number; overtimeCents: number; grossCents: number };

/**
 * Supplements on top of the hour already paid at the base rate, in hundredths
 * of a percent (2500 is +25 %), so the arithmetic stays in integers.
 */
export type Supplements = { night: number; holiday: number; overtime: number };

/** What a business's pay policy (ADR 0035) tells the arithmetic. */
export type PayRules = {
  /** The jurisdiction's holidays less the ones the policy does not count. */
  calendar: HolidayCalendar;
  /** Local minutes after midnight; a window whose start is after its end runs across midnight. */
  night: { startMinute: number; endMinute: number };
  supplements: Supplements;
  /** The business's (ADR 0045): agreed hours are a week's, or a calendar month's, and overtime is judged the same way. */
  hoursBasis: HoursBasis;
};

const MINUTE_MS = 60_000;

/** Every calendar date from `from` to `to`, both included. */
export function datesIn(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** Whether every year the window touches has a holiday row. */
export function holidaysKnown(calendar: HolidayCalendar, from: string, to: string): boolean {
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year += 1) {
    if (!calendar.covers(year)) return false;
  }
  return true;
}

const overlap = (i: Interval, start: Date, end: Date): number =>
  Math.max(0, Math.min(i.end.getTime(), end.getTime()) - Math.max(i.start.getTime(), start.getTime()));

/**
 * Agreed minutes over `dates`: a working day carries a fifth of the weekly
 * hours, and a §53 pre-holiday day three hours less, scaled for part time.
 * Weekends and public holidays carry none.
 */
export function agreedMinutes(dates: string[], weeklyHours: number, calendar: HolidayCalendar): number {
  const daily = (weeklyHours * 60) / 5;
  const shortening = (3 * 60 * weeklyHours) / 40;
  return dates.reduce((sum, date) =>
    sum + (calendar.isWorkingDay(date) ? daily - (calendar.isShortenedDay(date) ? shortening : 0) : 0), 0);
}

/** Every date of the calendar month `date` falls in. */
function monthOf(date: string): string[] {
  const month = date.slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return datesIn(`${month}-01`, last);
}

/**
 * Agreed minutes over `dates` (one calendar month or part of it) from hours a
 * month: the month's figure spread over its working days as `agreedMinutes`
 * weighs them, so a whole month is exactly the figure.
 */
function agreedMonthMinutes(dates: string[], monthlyHours: number, calendar: HolidayCalendar): number {
  const whole = agreedMinutes(monthOf(dates[0]), 1, calendar);
  return whole === 0 ? 0 : (monthlyHours * 60 * agreedMinutes(dates, 1, calendar)) / whole;
}

/** Monday of the ISO week `date` falls in. */
const weekOf = (date: string): string => addDays(date, 1 - (new Date(`${date}T00:00:00Z`).getUTCDay() || 7));

/**
 * One employee's hours in the inclusive local-date window `[from, to]`.
 * Intervals are clipped to the window, so a night shift across the period
 * boundary is paid half in each period.
 *
 * Overtime (TLS §44): with summed working time agreed, hours over the agreed
 * time of the whole period; without it, week by week (Monday–Sunday, clipped
 * to the window), so a long week is not averaged away by a short one. On a
 * monthly business (ADR 0045) the agreed hours are a month's and the
 * buckets are calendar months, clipped to the window, instead of weeks.
 */
export function hoursFor(
  intervals: Interval[],
  window: { from: string; to: string },
  timeZone: string,
  terms: Terms,
  { calendar, night: nightWindow, hoursBasis }: PayRules,
): Hours {
  const windowStart = fromLocal(window.from, 0, timeZone);
  const windowEnd = fromLocal(addDays(window.to, 1), 0, timeZone);
  const byDate = new Map<string, number>();
  let night = 0;
  let holiday = 0;

  for (const raw of intervals) {
    const interval = {
      start: new Date(Math.max(raw.start.getTime(), windowStart.getTime())),
      end: new Date(Math.min(raw.end.getTime(), windowEnd.getTime())),
    };
    if (interval.end <= interval.start) continue;
    const last = localParts(new Date(interval.end.getTime() - 1), timeZone).date;
    for (let date = localParts(interval.start, timeZone).date; date <= last; date = addDays(date, 1)) {
      const dayStart = fromLocal(date, 0, timeZone);
      const dayEnd = fromLocal(addDays(date, 1), 0, timeZone);
      const worked = overlap(interval, dayStart, dayEnd);
      byDate.set(date, (byDate.get(date) ?? 0) + worked);
      const nightStart = fromLocal(date, nightWindow.startMinute, timeZone);
      const nightEnd = fromLocal(date, nightWindow.endMinute, timeZone);
      night += nightWindow.startMinute < nightWindow.endMinute
        ? overlap(interval, nightStart, nightEnd)
        : overlap(interval, dayStart, nightEnd) + overlap(interval, nightStart, dayEnd);
      if (calendar.isPublicHoliday(date)) holiday += worked;
    }
  }

  const totalMs = [...byDate.values()].reduce((sum, ms) => sum + ms, 0);
  const minutes = (ms: number) => Math.round(ms / MINUTE_MS);
  const hours = { totalMinutes: minutes(totalMs), nightMinutes: minutes(night), holidayMinutes: minutes(holiday) };
  const weekly = terms.contractWeeklyHours;
  if (weekly === null) return { ...hours, overtimeMinutes: null, agreedMinutes: null };

  const dates = datesIn(window.from, window.to);
  // Weeks, or calendar months on a monthly business, each clipped to the window.
  const bucketOf = hoursBasis === 'month' ? (date: string) => date.slice(0, 7) : weekOf;
  const agreedIn = hoursBasis === 'month' ? agreedMonthMinutes : agreedMinutes;
  const buckets = new Map<string, string[]>();
  for (const date of dates) buckets.set(bucketOf(date), [...(buckets.get(bucketOf(date)) ?? []), date]);
  const agreed = [...buckets.values()].reduce((sum, bucket) => sum + agreedIn(bucket, weekly, calendar), 0);
  if (terms.summedWorkingTime) {
    return { ...hours, agreedMinutes: Math.round(agreed), overtimeMinutes: Math.max(0, hours.totalMinutes - Math.round(agreed)) };
  }
  let overtime = 0;
  for (const bucket of buckets.values()) {
    const workedMinutes = bucket.reduce((sum, date) => sum + (byDate.get(date) ?? 0), 0) / MINUTE_MS;
    overtime += Math.max(0, workedMinutes - agreedIn(bucket, weekly, calendar));
  }
  return { ...hours, agreedMinutes: Math.round(agreed), overtimeMinutes: Math.round(overtime) };
}

/**
 * Gross amounts in cents at `rate` euros an hour, or null without a rate. Every
 * hour is paid once at the base rate; night, holiday and overtime add the
 * policy's supplement on top, so an hour that is all three earns all three
 * (verify with an accountant).
 */
export function payFor(hours: Hours, rate: string | null, supplements: Supplements): Pay | null {
  if (rate === null) return null;
  const rateCents = Math.round(Number(rate) * 100);
  const cents = (minutes: number) => Math.round((minutes * rateCents) / 60);
  // Minutes × cents × hundredths of a percent stay exact integers, and the one
  // division rounds the same rational the former `× 0.25 / 60` did.
  const supplement = (minutes: number, hundredths: number) => Math.round((minutes * rateCents * hundredths) / 600_000);
  const pay = {
    baseCents: cents(hours.totalMinutes),
    nightCents: supplement(hours.nightMinutes, supplements.night),
    holidayCents: supplement(hours.holidayMinutes, supplements.holiday),
    overtimeCents: supplement(hours.overtimeMinutes ?? 0, supplements.overtime),
  };
  return { ...pay, grossCents: pay.baseCents + pay.nightCents + pay.holidayCents + pay.overtimeCents };
}

/** Worked time with the rate it is paid at (`rates.ts`); null when neither the person nor the role has one. */
export type RatedInterval = Interval & { rate: string | null };

/**
 * One person's pay when the rate can differ from shift to shift (ADR 0038).
 * `hours` is `hoursFor` over the same intervals. One rate throughout is
 * `payFor` exactly. Several rates: base, night and holiday are summed rate by
 * rate, and overtime, which belongs to the week or the period rather than to a
 * shift, earns its supplement on the person's average hourly pay (verify with
 * an accountant); `rate` is then null and `varies` says why. Any worked time
 * without a rate leaves the whole row unpriced, never partly paid.
 */
export function payForRated(
  hours: Hours,
  intervals: RatedInterval[],
  window: { from: string; to: string },
  timeZone: string,
  rules: PayRules,
): { rate: string | null; varies: boolean; pay: Pay | null } {
  // Keyed by value, so `12.5` and `12.50` are one rate; the rate is reported as first written.
  const byRate = new Map<number | null, { rate: string | null; own: Interval[] }>();
  for (const i of intervals) {
    const key = i.rate === null ? null : Number(i.rate);
    const group = byRate.get(key) ?? { rate: i.rate, own: [] };
    group.own.push(i);
    byRate.set(key, group);
  }
  const groups = [...byRate.values()].map(({ rate, own }) => ({
    rate, hours: hoursFor(own, window, timeZone, { contractWeeklyHours: null, summedWorkingTime: false }, rules),
  })).filter((group) => group.hours.totalMinutes > 0);
  if (groups.some((group) => group.rate === null)) return { rate: null, varies: false, pay: null };
  if (groups.length <= 1) {
    const rate = groups[0]?.rate ?? null;
    return { rate, varies: false, pay: payFor(hours, rate, rules.supplements) };
  }
  const parts = groups.map((group) => payFor(group.hours, group.rate, rules.supplements)!);
  const sum = (key: 'baseCents' | 'nightCents' | 'holidayCents') => parts.reduce((total, part) => total + part[key], 0);
  const baseCents = sum('baseCents');
  const minutes = groups.reduce((total, group) => total + group.hours.totalMinutes, 0);
  const pay = {
    baseCents, nightCents: sum('nightCents'), holidayCents: sum('holidayCents'),
    overtimeCents: Math.round(((hours.overtimeMinutes ?? 0) * baseCents * rules.supplements.overtime) / (minutes * 10_000)),
  };
  return { rate: null, varies: true, pay: { ...pay, grossCents: pay.baseCents + pay.nightCents + pay.holidayCents + pay.overtimeCents } };
}

/**
 * One person's pay when a monthly salary is in force on some day of the
 * window (ADR 0046). The salary is paid whatever the hours: each day it is in
 * force carries its working-day share of that month's salary (weighed as
 * `agreedMinutes` weighs days, so a whole month is exactly the salary), times
 * `share`, this location's part of the person's work. Work starting on a
 * salaried day earns the night and holiday supplements at the hourly value
 * salary ÷ that month's agreed hours, and its overtime hours are paid at that
 * value on top of the salary, which covers only the agreed hours, plus the
 * overtime supplement (verify with an accountant). Work on other days is
 * priced by the hour as in `payForRated`. Unpriced when hourly work has no
 * rate, or when salaried night or holiday work needs an hourly value and the
 * agreed hours are not set.
 */
export function payForSalaried(
  hours: Hours,
  intervals: RatedInterval[],
  window: { from: string; to: string },
  timeZone: string,
  terms: Terms,
  rules: PayRules,
  salaryOn: (date: string) => string | null,
  share = 1,
): { salary: string | null; varies: boolean; pay: Pay | null } {
  const { calendar } = rules;
  const weekly = terms.contractWeeklyHours;
  const monthAgreed = (date: string) => (weekly === null ? null
    : rules.hoursBasis === 'month' ? weekly * 60 : agreedMinutes(monthOf(date), weekly, calendar));

  const salaries = new Set<number>();
  let salaryCents = 0;
  for (const date of datesIn(window.from, window.to)) {
    const salary = salaryOn(date);
    if (salary === null) continue;
    salaries.add(Number(salary));
    const whole = agreedMinutes(monthOf(date), 1, calendar);
    if (whole > 0) salaryCents += (Number(salary) * 100 * agreedMinutes([date], 1, calendar)) / whole;
  }

  // Cents an hour for each piece of work: the salary's hourly value on a
  // salaried day (null without agreed hours), else the hourly rate.
  const groups = new Map<string, { salaried: boolean; centsPerHour: number | null; own: Interval[] }>();
  for (const i of intervals) {
    const date = localParts(i.start, timeZone).date;
    const salary = salaryOn(date);
    const agreed = salary === null ? null : monthAgreed(date);
    const centsPerHour = salary !== null ? (agreed ? (Number(salary) * 100 * 60) / agreed : null)
      : i.rate === null ? null : Math.round(Number(i.rate) * 100);
    const key = `${salary !== null}:${centsPerHour}`;
    const group = groups.get(key) ?? { salaried: salary !== null, centsPerHour, own: [] };
    group.own.push(i);
    groups.set(key, group);
  }
  const priced = [...groups.values()].map((group) => ({
    ...group, hours: hoursFor(group.own, window, timeZone, { contractWeeklyHours: null, summedWorkingTime: false }, rules),
  })).filter((group) => group.hours.totalMinutes > 0);
  const hourly = priced.filter((group) => !group.salaried);
  const unpriced = priced.some((group) => group.centsPerHour === null
    && (!group.salaried || group.hours.nightMinutes > 0 || group.hours.holidayMinutes > 0));
  const salary = salaries.size === 1 && hourly.length === 0 ? [...salaries][0].toFixed(2) : null;
  if (unpriced) return { salary, varies: salary === null, pay: null };

  const supplement = (minutes: number, centsPerHour: number, hundredths: number) => (minutes * centsPerHour * hundredths) / 600_000;
  const sum = (pick: (group: (typeof priced)[number]) => number) => priced.reduce((total, group) => total + pick(group), 0);
  const minutes = sum((group) => group.hours.totalMinutes);
  const salariedMinutes = sum((group) => (group.salaried ? group.hours.totalMinutes : 0));
  const weighted = (only: (group: (typeof priced)[number]) => boolean) =>
    sum((group) => (only(group) ? group.hours.totalMinutes * (group.centsPerHour ?? 0) : 0));
  const overtime = hours.overtimeMinutes ?? 0;
  // Overtime belongs to the week or the period, not to a piece of work: its
  // supplement is on the average hourly value, and the share of it worked on
  // salaried days is paid at the salaried average, as the salary does not cover it.
  const salariedOvertime = minutes === 0 ? 0 : (overtime * salariedMinutes) / minutes;
  const pay = {
    baseCents: Math.round(salaryCents * share
      + sum((group) => (group.salaried ? 0 : (group.hours.totalMinutes * group.centsPerHour!) / 60))
      + (salariedMinutes === 0 ? 0 : (salariedOvertime * weighted((group) => group.salaried)) / salariedMinutes / 60)),
    nightCents: Math.round(sum((group) => supplement(group.hours.nightMinutes, group.centsPerHour ?? 0, rules.supplements.night))),
    holidayCents: Math.round(sum((group) => supplement(group.hours.holidayMinutes, group.centsPerHour ?? 0, rules.supplements.holiday))),
    overtimeCents: minutes === 0 ? 0 : Math.round(supplement(overtime, weighted(() => true) / minutes, rules.supplements.overtime)),
  };
  return { salary, varies: salary === null, pay: { ...pay, grossCents: pay.baseCents + pay.nightCents + pay.holidayCents + pay.overtimeCents } };
}
