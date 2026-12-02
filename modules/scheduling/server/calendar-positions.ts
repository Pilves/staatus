import { historyChanges, historyHasDependents, historySnapshots, recordHistory } from './calendar-history-snapshot';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { business, schedulePeriod, role, shift } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import {
  inLocationScope,
  tenantStaffAccess,
  type OwnerRequest,
  type TenantStaffAccess,
} from './access';
import { fromLocal, localParts } from '../rules/zoned';
import { addDays } from './schedule-view';
import { MAX_BREAK_MINUTES, ruleBreak } from './shift-break';
import { staffingSlots } from './calendar-demand';
import { addedOpenings } from './opening-choices';
import { lockStaffingLocation } from './staffing-day-lock';
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const uuid = z.string().regex(uuidPattern);
const input = z
  .object({
    periodId: z.string().regex(uuidPattern),
    date: isoDateValue,
    roleId: z.string().regex(uuidPattern),
    start: time,
    end: time,
    count: z.number().int().min(1).max(50),
  })
  .strict()
  .refine((v) => v.start !== v.end);
// One open-position group as the day dialog showed it, and what it becomes.
const changeInput = z
  .object({
    periodId: uuid,
    roleId: uuid,
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    open: z.number().int().min(1).max(1000),
    added: z.number().int().min(0).max(1000),
    expected: z.array(z.object({
      lineageId: uuid, breakMinutes: z.number().int().min(0).max(MAX_BREAK_MINUTES),
      isManualOverride: z.boolean(), note: z.string().max(500).nullable(),
    }).strict()).max(1000),
    demandBreaks: z.array(z.number().int().min(0).max(MAX_BREAK_MINUTES)).max(1000),
    start: time,
    end: time,
    breakMinutes: z.number().int().min(0).max(MAX_BREAK_MINUTES),
    count: z.number().int().min(0).max(50),
  })
  .strict()
  // A removal keeps the group's own hours, a 24-hour one included.
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt) && (v.count === 0 || (v.added > 0 && v.start !== v.end)));

/** The draft period an openings write goes to, locked through the write as every draft edit holds it. */
async function lockedDraft(tx: Tx, access: TenantStaffAccess, periodId: string) {
  const [observed] = await tx.select({ locationId: schedulePeriod.locationId }).from(schedulePeriod)
    .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
  if (!observed) return { error: 'not_found' } as const;
  if (!inLocationScope(access, observed.locationId)) return { error: 'forbidden' } as const;
  if (!await lockStaffingLocation(tx, access.businessId, observed.locationId)) return { error: 'not_found' } as const;
  const [period] = await tx
    .select()
    .from(schedulePeriod)
    .where(
      and(
        eq(schedulePeriod.id, periodId),
        eq(schedulePeriod.businessId, access.businessId),
      ),
    )
    .for('update');
  if (!period || period.locationId !== observed.locationId) return { error: 'not_found' } as const;
  if (!inLocationScope(access, period.locationId))
    return { error: 'forbidden' } as const;
  if (period.status !== 'draft')
    return { error: 'period_not_draft' } as const;
  return { period };
}

/** Local hours on a date as a range; null for a spring-forward wall time, which must never silently move the cover. */
function localRange(date: string, from: string, to: string, zone: string) {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const endDate = to < from ? addDays(date, 1) : date;
  const start = fromLocal(date, minutes(from), zone),
    end = fromLocal(endDate, minutes(to), zone);
  if (
    localParts(start, zone).date !== date ||
    localParts(start, zone).minutes !== minutes(from) ||
    localParts(end, zone).date !== endDate ||
    localParts(end, zone).minutes !== minutes(to) ||
    end <= start
  )
    return null;
  return { range: `[${start.toISOString()},${end.toISOString()})`, minutes: (end.getTime() - start.getTime()) / 60_000 };
}

async function timeZone(tx: Tx, businessId: string) {
  const [tenant] = await tx
    .select({ zone: business.timeZone })
    .from(business)
    .where(eq(business.id, businessId));
  return tenant.zone;
}

/** All extra positions for one day commit together; nobody is assigned or notified. */
export async function addCalendarPositions(
  request: OwnerRequest,
  body: unknown,
) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  return withTenantContext(access.businessId, async (tx) => {
    const locked = await lockedDraft(tx, access, v.periodId);
    if ('error' in locked) return locked;
    const { period } = locked;
    if (v.date < period.startDate || v.date > period.endDate)
      return { error: 'invalid_request' } as const;
    const [found] = await tx
      .select({ id: role.id })
      .from(role)
      .where(
        and(eq(role.id, v.roleId), eq(role.businessId, access.businessId)),
      );
    if (!found) return { error: 'unknown_role' } as const;
    const local = localRange(v.date, v.start, v.end, await timeZone(tx, access.businessId));
    if (!local) return { error: 'invalid_request' } as const;
    const before = await historySnapshots(tx, access.businessId, v.periodId);
    const range = local.range;
    const inserted = await tx
      .insert(shift)
      .values(
        Array.from({ length: v.count }, () => ({
          businessId: access.businessId,
          periodId: v.periodId,
          locationId: period.locationId,
          roleId: v.roleId,
          timeRange: range,
          isManualOverride: true,
          breakMinutes: ruleBreak(access.businessId, sql`${range}::tstzrange`),
        })),
      ).returning({ id: shift.id });
    return { ok: true as const, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, v.periodId), new Set(inserted.map(row => row.id)))) };
  });
}

/**
 * Edits or removes one day's open positions at one role and time:
 * new hours and break, and how many there are, `count: 0` removing them.
 * Edits affect added openings; a removal with none added deletes one observed
 * real opening and leaves its staffing need as demand. Assigned shifts never
 * change. The request snapshots real openings and synthetic demand as seen;
 * a changed group is refused as `changed`. A draft only, as one undo step.
 */
export async function changeCalendarPositions(
  request: OwnerRequest,
  body: unknown,
) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = changeInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  const from = new Date(v.startsAt), to = new Date(v.endsAt);
  return withTenantContext(access.businessId, async (tx) => {
    const locked = await lockedDraft(tx, access, v.periodId);
    if ('error' in locked) return locked;
    const { period } = locked;
    const zone = await timeZone(tx, access.businessId);
    const date = localParts(from, zone).date;
    if (date < period.startDate || date > period.endDate)
      return { error: 'invalid_request' } as const;
    const local = v.count ? localRange(date, v.start, v.end, zone) : null;
    if (v.count && (!local || v.breakMinutes >= local.minutes))
      return { error: 'invalid_request' } as const;
    const current = `[${from.toISOString()},${to.toISOString()})`;
    // Lock first, then read the holders in a statement of their own: a locking
    // read rechecks only the locked rows after a wait, so an assignment
    // committed meanwhile would still read as open (as `removeShift` does).
    await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${v.periodId}
      and role_id=${v.roleId} and time_range=${current}::tstzrange for update`);
    // Hand-added positions first: an unedited staffing opening stays for the run to fill.
    const { rows } = await tx.execute(sql`select s.id, s.lineage_id, s.break_minutes, s.is_manual_override, s.note, a.shift_id is not null as assigned
      from scheduling.shift s left join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
      where s.business_id=${access.businessId} and s.period_id=${v.periodId} and s.role_id=${v.roleId} and s.time_range=${current}::tstzrange
      order by s.is_manual_override desc, s.lineage_id, s.id`);
    const openRows = rows.filter((row) => row.assigned !== true);
    const open = openRows.map((row) => String(row.id));
    // Match the real openings shown by lineage across published/draft copies.
    // Preparing the day may also materialize previously synthetic demand.
    const unmatched = [...openRows];
    const observed = new Set<string>();
    for (const expected of v.expected) {
      const index = unmatched.findIndex(row => String(row.lineage_id) === expected.lineageId
        && Number(row.break_minutes) === expected.breakMinutes
        && row.is_manual_override === expected.isManualOverride && (row.note ?? null) === expected.note);
      if (index < 0) return { error: 'changed' } as const;
      observed.add(String(unmatched[index].id));
      unmatched.splice(index, 1);
    }
    const materialized = unmatched.map(row => Number(row.break_minutes)).sort((a, b) => a - b);
    const demand = [...v.demandBreaks].sort((a, b) => a - b);
    if (unmatched.some(row => row.is_manual_override !== false || row.note != null)
      || materialized.length !== demand.length || materialized.some((n, index) => n !== demand[index]))
      return { error: 'changed' } as const;
    const needed = (await staffingSlots(tx, access.businessId, period.locationId, date, date))
      .filter((slot) => slot.roleId === v.roleId && slot.startsAt === from.getTime() && slot.endsAt === to.getTime())
      .reduce((total, slot) => total + slot.headcount, 0);
    const added = open.slice(0, addedOpenings(open.length, rows.length, needed));
    if (open.length !== v.open || added.length !== v.added)
      return { error: 'changed' } as const;
    // When no added cover exists, Remove can delete one real opening. The
    // staffing target remains, so the calendar shows it again as demand.
    const kept = added.slice(0, v.count);
    const removed = v.added === 0 ? open.filter(id => observed.has(id)).slice(0, 1) : added.slice(v.count);
    if (v.added === 0 && removed.length !== 1) return { error: 'changed' } as const;
    for (const id of removed)
      if (await historyHasDependents(tx, access.businessId, id)) return { error: 'changed' } as const;
    const before = await historySnapshots(tx, access.businessId, v.periodId);
    const scope = (ids: string[]) => and(eq(shift.businessId, access.businessId), eq(shift.periodId, v.periodId), inArray(shift.id, ids));
    if (removed.length) await tx.delete(shift).where(scope(removed));
    if (local && kept.length)
      await tx.update(shift).set({ timeRange: local.range, breakMinutes: v.breakMinutes, isManualOverride: true }).where(scope(kept));
    const inserted = local && v.count > added.length
      ? await tx.insert(shift).values(Array.from({ length: v.count - added.length }, () => ({
        businessId: access.businessId, periodId: v.periodId, locationId: period.locationId, roleId: v.roleId,
        timeRange: local.range, isManualOverride: true, breakMinutes: v.breakMinutes,
      }))).returning({ id: shift.id })
      : [];
    return { ok: true as const, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, v.periodId), new Set([...added, ...removed, ...inserted.map((row) => row.id)]))) };
  });
}
