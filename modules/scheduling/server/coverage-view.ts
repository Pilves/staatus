import { addDays, DAY_MS } from '../../../lib/dates';
import type { CoverageCalendar, CoverageShift, CoverageShortfall } from './coverage-calendar';

/**
 * The coverage calendar's arithmetic, kept pure so it is tested without a
 * database: which days the grid shows, where the arrows go, which venue a visit
 * opens, and whether a venue's day is covered or short.
 *
 * Calendar arithmetic stays on plain `YYYY-MM-DD` dates, as in
 * `schedule-view.ts`; the read has already placed every shift on its local day.
 */

export type CalendarView = 'week' | 'month';

const at = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const monday = (date: string) => addDays(date, -((at(date).getUTCDay() + 6) % 7));
const addMonths = (date: string, months: number) => {
  const first = at(`${date.slice(0, 7)}-01`);
  first.setUTCMonth(first.getUTCMonth() + months);
  return iso(first);
};

export function validDate(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(at(value).getTime()) && iso(at(value)) === value);
}

/**
 * The grid for `date`: a Monday–Sunday week, or the month padded out to whole
 * weeks. `inView` is false for a padding day, which the grid shows greyed.
 * Moving a month lands on today when today is in that month, else on the 1st.
 */
export function calendarGrid(view: CalendarView, date: string, today: string) {
  const days = view === 'week'
    ? Array.from({ length: 7 }, (_, index) => addDays(monday(date), index))
    : (() => {
      const first = `${date.slice(0, 7)}-01`;
      const start = monday(first);
      const end = addDays(monday(addDays(addMonths(date, 1), -1)), 6);
      return Array.from({ length: (at(end).getTime() - at(start).getTime()) / DAY_MS + 1 }, (_, i) => addDays(start, i));
    })();
  const month = (offset: number) => {
    const first = addMonths(date, offset);
    return today.slice(0, 7) === first.slice(0, 7) ? today : first;
  };
  return {
    days,
    from: days[0],
    to: days[days.length - 1],
    inView: (day: string) => view === 'week' || day.slice(0, 7) === date.slice(0, 7),
    previous: view === 'week' ? addDays(date, -7) : month(-1),
    next: view === 'week' ? addDays(date, 7) : month(1),
  };
}

/** A cosmetic, host-only preference; always validate it against accessible venues. */
export const coverageVenueCookie = 'olek_overview_venue';

/** URL wins over the remembered choice. All is explicit; a fresh visit starts at one venue. */
export function parseVenues(value: string | undefined, all: string[], remembered?: string): string[] | null {
  const requested = value ?? remembered;
  if (requested === 'all') return null;
  const wanted = new Set((requested ?? '').split(',').filter(Boolean));
  const picked = all.filter((id) => wanted.has(id));
  if (picked.length === 0) return all.slice(0, 1);
  // Preserve existing multi-venue bookmarks.
  return picked.length === all.length && all.length > 1 ? null : picked;
}

export function calendarHref(query: { view: CalendarView; date?: string; venues: string[] | null; home?: boolean }) {
  const params = new URLSearchParams();
  if (query.home) params.set('home', '1');
  if (query.view === 'week') params.set('view', 'week');
  if (query.date) params.set('date', query.date);
  params.set('venues', query.venues === null ? 'all' : query.venues.join(','));
  const search = params.toString();
  return search ? `/manager?${search}` : '/manager';
}

/**
 * One venue on one day. `short` when any shift is open or a target is still
 * short with no shift behind it; `covered` when shifts exist and all have
 * someone; `empty` when a schedule covers the day but nothing is needed;
 * `none` when no schedule covers the day yet.
 */
export type VenueDayState = 'short' | 'covered' | 'empty' | 'none';

export type VenueDay = {
  state: VenueDayState;
  /** Shifts with somebody on them. */
  filled: number;
  /** Open shifts plus people a target is short beyond them. */
  missing: number;
  draft: boolean;
  shifts: CoverageShift[];
  shortfalls: CoverageShortfall[];
};

export function coverageIndex(calendar: CoverageCalendar) {
  const shifts = new Map<string, CoverageShift[]>();
  const shortfalls = new Map<string, CoverageShortfall[]>();
  const push = <T,>(map: Map<string, T[]>, key: string, item: T) => map.set(key, [...(map.get(key) ?? []), item]);
  for (const shift of calendar.shifts) push(shifts, `${shift.locationId}|${shift.date}`, shift);
  for (const short of calendar.shortfalls) push(shortfalls, `${short.locationId}|${short.date}`, short);

  return (locationId: string, date: string): VenueDay => {
    const dayShifts = shifts.get(`${locationId}|${date}`) ?? [];
    const dayShort = shortfalls.get(`${locationId}|${date}`) ?? [];
    const periods = calendar.periods.filter((p) => p.locationId === locationId && p.startDate <= date && p.endDate >= date);
    const filled = dayShifts.filter((shift) => shift.employeeName !== null).length;
    const missing = dayShifts.length - filled + dayShort.reduce((sum, short) => sum + short.missing, 0);
    const state: VenueDayState = missing > 0 ? 'short'
      : dayShifts.length > 0 ? 'covered'
        : periods.length > 0 ? 'empty' : 'none';
    const draft = dayShifts.some((shift) => shift.status === 'draft')
      || dayShort.some((short) => short.status === 'draft')
      || (dayShifts.length === 0 && periods.some((p) => p.status === 'draft'));
    return { state, filled, missing, draft, shifts: dayShifts, shortfalls: dayShort };
  };
}

/** Remaining work in the visible month/week, including today but excluding past dates and padding. */
export function summarizeCoverage(calendar: CoverageCalendar, view: CalendarView, date: string, venues: string[] | null) {
  const grid = calendarGrid(view, date, calendar.today);
  const days = grid.days.filter((day) => grid.inView(day) && day >= calendar.today);
  const locations = calendar.locations.filter((l) => venues === null || venues.includes(l.id));
  const venueDay = coverageIndex(calendar);
  const entries = days.flatMap((day) => locations.map((l) => venueDay(l.id, day)));
  const filled = entries.reduce((sum, day) => sum + day.filled, 0);
  const total = entries.reduce((sum, day) => sum + day.shifts.length, 0);
  return {
    from: days[0] ?? null, to: days[days.length - 1] ?? null, filled, total, open: total - filled,
    additionalNeeded: entries.reduce((sum, day) => sum + day.shortfalls.reduce((n, gap) => n + gap.missing, 0), 0),
    // Dates, not venue-days: a date counts once even if several venues lack a schedule.
    unscheduledDays: days.filter((day) => locations.some((l) => venueDay(l.id, day).state === 'none')).length,
  };
}

export type CoverageHeat = 'covered' | 'low' | 'medium' | 'high' | 'unknown' | 'empty';

/** Staffing positions, not unique people. Target shortfalls already exclude open shifts. */
export function coverageHeat(days: VenueDay[]) {
  const assigned = days.reduce((n, day) => n + day.filled, 0);
  const missing = days.reduce((n, day) => n + day.missing, 0);
  const needed = assigned + missing;
  const unknown = days.filter((day) => day.state === 'none').length;
  const heat: CoverageHeat = missing > 0
    ? missing / needed <= 0.25 ? 'low' : missing / needed <= 0.5 ? 'medium' : 'high'
    : unknown > 0 ? 'unknown' : needed > 0 ? 'covered' : 'empty';
  return { assigned, missing, needed, unknown, heat };
}

/** Same-named roles aggregate across selected venues; each shift is one position.
 * Target gaps are additional to existing shifts, including open ones. */
export function coverageRoles(days: VenueDay[]) {
  const roles = new Map<string, { name: string; assigned: number; needed: number }>();
  const role = (name: string) => {
    let value = roles.get(name);
    if (!value) { value = { name, assigned: 0, needed: 0 }; roles.set(name, value); }
    return value;
  };
  for (const day of days) {
    for (const shift of day.shifts) {
      const value = role(shift.roleName);
      value.needed++;
      if (shift.employeeName !== null) value.assigned++;
    }
    for (const gap of day.shortfalls) role(gap.roleName).needed += gap.missing;
  }
  return [...roles.values()].filter((value) => value.needed > 0);
}
