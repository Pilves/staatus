import type { CalendarReview } from './calendar-publication';
import type { CalendarData } from './calendar-read';

type ReviewedPeriod = CalendarReview['periods'][number];
type ReviewedOpening = ReviewedPeriod['diff']['unfilled'][number];
export type OpeningTarget = {
  periodId: string;
  shiftId: string;
  roleId: string;
  startsAt: number;
  endsAt: number;
  date: string;
};

/** Preserve exact identity; similar hours in a replacement draft are not the reviewed opening. */
export function reviewedOpeningTarget(period: ReviewedPeriod, shift: ReviewedOpening): OpeningTarget {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: period.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(shift.start));
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return {
    periodId: period.periodId, shiftId: shift.shiftId, roleId: shift.roleId,
    startsAt: new Date(shift.start).getTime(), endsAt: new Date(shift.end).getTime(),
    date: `${part('year')}-${part('month')}-${part('day')}`,
  };
}
export function reviewHasOpening(review: CalendarReview, target: OpeningTarget): boolean {
  const period = review.periods.find(p => p.periodId === target.periodId && p.status === 'draft');
  const shift = period?.diff.unfilled.find(s => s.shiftId === target.shiftId);
  if (!period || !shift) return false;
  const current = reviewedOpeningTarget(period, shift);
  return Object.entries(target).every(([key, value]) => current[key as keyof OpeningTarget] === value);
}
export function calendarHasOpening(data: CalendarData, target: OpeningTarget): boolean {
  const period = data.periods.find(p => p.id === target.periodId && p.status === 'draft');
  const shift = period?.shifts.find(s => s.id === target.shiftId);
  return !!shift && shift.isOpen && shift.employeeId === null && shift.roleId === target.roleId &&
    shift.startsAt === target.startsAt && shift.endsAt === target.endsAt && shift.date === target.date;
}
