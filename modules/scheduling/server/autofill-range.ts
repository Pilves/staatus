import type { PeriodSummary } from './periods';
import { currentPeriods } from './calendar-view';
import { addDays } from './schedule-view';

/** Split a requested range at existing schedule boundaries, without overlapping them. */
export function autoFillSegments(startDate: string, endDate: string, locationId: string, periods: PeriodSummary[], accountingPeriodWeeks: number | null = null) {
  const selected = currentPeriods(periods).filter(p => p.locationId === locationId && p.endDate >= startDate && p.startDate <= endDate);
  const segments: { startDate: string; endDate: string; period?: PeriodSummary }[] = [];
  let cursor = startDate;
  function gap(from: string, to: string) {
    while (from <= to) {
      const monthEnd = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
      const limit = accountingPeriodWeeks ? addDays(from, accountingPeriodWeeks * 7 - 1) : monthEnd;
      const end = limit < to ? limit : to;
      segments.push({ startDate: from, endDate: end });
      from = addDays(end, 1);
    }
  }
  for (const period of selected) {
    if (period.startDate > cursor) gap(cursor, addDays(period.startDate, -1));
    segments.push({ startDate: cursor > period.startDate ? cursor : period.startDate, endDate: endDate < period.endDate ? endDate : period.endDate, period });
    cursor = addDays(period.endDate, 1);
    if (cursor > endDate) break;
  }
  if (cursor <= endDate) gap(cursor, endDate);
  return segments;
}
