import { and, eq, gte, lte } from 'drizzle-orm';
import { business, calendarDayNote } from '@/db/schema';
import { calendarDemand, staffingSlots } from './calendar-demand';
import { calendarOverstaffing, type CalendarOverstaffing } from './calendar-overstaffing';
import { withTenantContext } from '../../../db/client';
import { readCalendarDisplay } from '@/lib/owner/calendar-display-read';
import type { CalendarDisplay } from '@/lib/owner/calendar-display';
import { listPeriods, type PeriodSummary } from './periods';
import { getScheduleGrid, type GridShift } from './grid';
import { getBuilderAvailabilityRange } from './builder-availability';
import { listStaffingTargets } from './staffing';
import type { StaffingWindow } from './new-shift-hours';
import {
  inLocationScope,
  tenantStaffAccess,
  type OwnerRequest,
} from './access';
import { uuidPattern } from '@/lib/people/input';
import {
  calendarChanges,
  currentPeriods,
  notesChanged,
  type CalendarChange,
} from './calendar-view';
import type { BuilderAvailability } from './builder-view';
import { holidaysBetween, shortenedDaysBetween } from './payroll/holidays';

export type CalendarPeriod = PeriodSummary & {
  shifts: GridShift[];
  timeZone: string;
  minDailyRestHours: number;
};
export type CalendarData = {
  periods: CalendarPeriod[];
  demand?: GridShift[];
  overstaffing?: CalendarOverstaffing[];
  noteDates?: string[];
  /** The venue's staffing windows, which a new shift's hours start from and a day's needs are counted by. */
  windows?: (StaffingWindow & { headcount: number })[];
  /** Effective date-specific needs, including explicit zero overrides. */
  needs?: { date: string; roleId: string; startTime: string; endTime: string; headcount: number; weekly: number; overridden: boolean }[];
  /** Public holidays in view and the §53 shortened days, from the payroll table. */
  holidays: { date: string; key: string }[];
  shortenedDays: string[];
  changes: CalendarChange[];
  availability: BuilderAvailability[];
  pending: number;
  /** The business's choice, already `times` when it has more than one location. */
  display: CalendarDisplay;
};
/** Existing authorized readers remain the source of truth; unread data fails the view closed. */
export async function getCalendar(
  request: OwnerRequest,
  venue: string,
  from: string,
  to: string,
): Promise<{ calendar: CalendarData } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue)) return { error: 'invalid_id' };
  if (!inLocationScope(access, venue)) return { error: 'forbidden' };
  const listed = await listPeriods(request);
  if ('error' in listed) return listed;
  const current = currentPeriods(
    listed.periods.filter((p) => p.locationId === venue),
  );
  const selected = current.filter(
    (p) => p.status === 'draft' || (p.startDate <= to && p.endDate >= from),
  );
  const periods: CalendarPeriod[] = [],
    changes: CalendarChange[] = [];
  let pending = 0;
  for (const p of selected) {
    const read = await getScheduleGrid(request, p.id);
    if ('error' in read) return read;
    const shifts = read.grid.weeks.flatMap((w) =>
      w.days.flatMap((d) => d.shifts),
    );
    periods.push({
      ...p,
      shifts,
      timeZone: read.grid.timeZone,
      minDailyRestHours: read.grid.minDailyRestHours,
    });
    if (p.status === 'draft') {
      const baseline = listed.periods.find(
        (b) =>
          b.locationId === venue &&
          b.startDate === p.startDate &&
          b.endDate === p.endDate &&
          b.status === 'published',
      );
      const live = baseline
        ? await getScheduleGrid(request, baseline.id)
        : null;
      if (live && 'error' in live) return live;
      // Preparing an unplanned day materializes its staffing need. Those
      // unchanged openings were already visible; only edits beyond them count.
      const baselineShifts = live
        ? live.grid.weeks.flatMap((w) => w.days.flatMap((d) => d.shifts))
        : await withTenantContext(access.businessId, tx => calendarDemand(tx, access.businessId, venue, p.startDate, p.endDate, [], true));
      const differences = calendarChanges(p.id, shifts, baselineShifts);
      changes.push(...differences);
      // Keep shared unchanged copies intact; only real changes, an edited
      // note (or a first unpublished date, even empty) need publication.
      if (!baseline || differences.length || notesChanged(shifts, baselineShifts)) pending++;
    }
  }
  const context = await getBuilderAvailabilityRange(request, venue, from, to);
  if ('error' in context) return context;
  // Only a default for new hours: a refused read leaves 09:00–17:00 rather than fail the view.
  const staffing = await listStaffingTargets(request, venue).catch(() => null);

  const { effective: display } = await withTenantContext(access.businessId, (tx) => readCalendarDisplay(tx, access.businessId));
  const [tenant] = await withTenantContext(access.businessId, (tx) => tx.select({ jurisdiction: business.jurisdiction }).from(business).where(eq(business.id, access.businessId)));
  return {
    calendar: {
      periods,
      noteDates: await withTenantContext(access.businessId, async tx => (await tx.selectDistinct({ date: calendarDayNote.date }).from(calendarDayNote).where(and(eq(calendarDayNote.businessId, access.businessId), eq(calendarDayNote.locationId, venue), gte(calendarDayNote.date, from), lte(calendarDayNote.date, to)))).map(row => row.date)),
      demand: await withTenantContext(access.businessId, tx => calendarDemand(tx, access.businessId, venue, from, to, periods.flatMap(p => p.shifts))),
      windows: staffing && 'staffing' in staffing ? staffing.staffing.targets : [],
      needs: await withTenantContext(access.businessId, tx => staffingSlots(tx, access.businessId, venue, from, to)),
      overstaffing: await withTenantContext(access.businessId, tx => calendarOverstaffing(tx, access.businessId, venue, periods.flatMap(p => p.shifts).filter(s => s.date >= from && s.date <= to))),
      holidays: holidaysBetween(tenant?.jurisdiction ?? '', from, to),
      shortenedDays: shortenedDaysBetween(tenant?.jurisdiction ?? '', from, to),
      changes,
      availability: context.availability,
      pending,
      display,
    },
  };
}
