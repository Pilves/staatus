import { and, eq } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { schedulePeriod } from '@/db/schema';
import { materializeCalendarDemand } from './calendar-demand';
import { z } from 'zod';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import {
  inLocationScope,
  tenantStaffAccess,
  type OwnerRequest,
} from './access';
import { createNextVersion, createPeriod, listPeriods } from './periods';
import { getScheduleGrid } from './grid';
import { currentPeriods } from './calendar-view';
import { lockStaffingLocation } from './staffing-day-lock';

const input = z
  .object({
    venue: z.string().regex(uuidPattern),
    date: isoDateValue,
    shiftId: z.string().regex(uuidPattern).optional(),
  })
  .strict();
/** Preparing an actual edit copies a published version; inspection never does. */
export function prepareCalendarDay(request: OwnerRequest, body: unknown) {
  return calendarDay(request, body, false);
}
export function readCalendarDay(request: OwnerRequest, body: unknown) {
  return calendarDay(request, body, true);
}
async function calendarDay(request: OwnerRequest, body: unknown, readOnly: boolean) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const { venue, date, shiftId } = parsed.data;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  const list = await listPeriods(request);
  if ('error' in list) return list;
  const current = currentPeriods(
    list.periods.filter((p) => p.locationId === venue),
  ).filter((p) => p.startDate <= date && p.endDate >= date);
  if (current.length > 1) return { error: 'period_overlap' } as const;
  let period = current[0];
  let mappedId = shiftId;
  if (!period) {
    if (readOnly) return { error: 'not_found' } as const;
    if (shiftId) return { error: 'not_found' } as const;
    const created = await createPeriod(request, {
      locationId: venue,
      startDate: date,
      endDate: date,
    });
    if ('error' in created) return created;
    period = created.period;
  } else if (period.status === 'published' && !readOnly) {
    const next = await createNextVersion(request, period.id, shiftId);
    if ('error' in next) return next;
    period = next.period;
    mappedId = next.shiftId ?? undefined;
    if (shiftId && !mappedId) return { error: 'review_stale' } as const;
  }
  if (period.status !== 'draft' && !(readOnly && period.status === 'published')) return { error: 'calendar_busy' } as const;
  if (!readOnly) {
    const synced = await withTenantContext(access.businessId, async tx => {
      if (!await lockStaffingLocation(tx, access.businessId, venue)) return false;
      const [current] = await tx.select({ status: schedulePeriod.status }).from(schedulePeriod)
        .where(and(eq(schedulePeriod.id, period.id), eq(schedulePeriod.businessId, access.businessId))).for('update');
      if (current?.status !== 'draft') return false;
      await materializeCalendarDemand(tx, access.businessId, period.id, venue, date);
      return true;
    });
    if (!synced) return { error: 'calendar_busy' } as const;
  }
  const result = await getScheduleGrid(request, period.id);
  if ('error' in result) return result;
  const shifts = result.grid.weeks.flatMap((w) =>
    w.days.flatMap((d) => d.shifts),
  );
  if (shiftId && !shifts.some((s) => s.id === mappedId && s.date === date))
    return { error: 'review_stale' } as const;
  return { period, grid: result.grid, shiftId: mappedId ?? null };
}
