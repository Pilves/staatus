import { historyChanges, historySnapshots, recordHistory } from './calendar-history-snapshot';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { business, schedulePeriod, shift, role } from '@/db/schema';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { tenantStaffAccess, inLocationScope, type OwnerRequest, type TenantStaffAccess } from './access';
import { readCalendarDay } from './calendar-edit';
import { acknowledgeInput, assignInDraft, type DraftWarning } from './draft';
import { isOverlapViolation, type Tx } from '@/db/tx';
import { fromLocal, localParts } from '../rules/zoned';
import { addDays } from './schedule-view';
import { materializeCalendarDemand, staffingSlots } from './calendar-demand';
import { createNextVersionIn, createPeriodIn } from './periods';
import { precheckTarget, type ShiftPrecheck } from './precheck-read';
import { diffShifts, type DiffShiftRow } from './diff';
import { ruleBreak } from './shift-break';
import { lockStaffingLocation } from './staffing-day-lock';
const uuid = z.string().regex(uuidPattern);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const position = { venue: uuid, date: isoDateValue, roleId: uuid, start: time, end: time };
const input = z.object({ ...position, employeeId: uuid,
  shiftId: uuid.optional(), demand: z.boolean().optional(),
  // Paste. Every assignment here is now one write.
  atomic: z.boolean().optional(),
  // The shift panel's Reassign on a published day: it may replace a holder or
  // fill a shift that has started, as the panel may on a draft.
  replace: z.boolean().optional(),
  acknowledge: acknowledgeInput,
// An existing shift brings its own hours, a 24-hour one included.
}).strict().refine(v => v.shiftId !== undefined || v.start !== v.end);
const check = z.object(position).strict().refine(v => v.start !== v.end);
// `shiftId` is the published shift the draft removed; `open` puts it back without its holder.
const restore = z.object({ venue: uuid, date: isoDateValue, shiftId: uuid, expectedEmployeeId: uuid.nullable(), open: z.boolean().optional(), acknowledge: acknowledgeInput }).strict();
/** Carries a refusal out of a transaction that it rolls back. */
class Rollback extends Error {
  constructor(readonly result: { error: string; warnings?: DraftWarning[] }) {
    super(result.error);
  }
}
class Unsaved extends Error {
  constructor(readonly result: { precheck: ShiftPrecheck; startsAt: number; endsAt: number }) {
    super('unsaved');
  }
}
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** The typed local hours as instants in the tenant's zone; null when the clocks skip either one. */
function instants(v: { date: string; start: string; end: string }, zone: string) {
  const endDate = v.end < v.start ? addDays(v.date, 1) : v.date;
  const start = fromLocal(v.date, minutes(v.start), zone), end = fromLocal(endDate, minutes(v.end), zone);
  if (localParts(start, zone).date !== v.date || localParts(start, zone).minutes !== minutes(v.start) || localParts(end, zone).date !== endDate || localParts(end, zone).minutes !== minutes(v.end) || end <= start)
    return null;
  return { start, end };
}

/** The day's current period, read in the caller's transaction: the newest version of its range, never a superseded one. */
export async function dayPeriod(
  tx: Tx, businessId: string, venue: string, date: string,
): Promise<{ error: 'period_overlap' } | { period: { id: string; status: string } | null }> {
  const { rows } = await tx.execute(sql`
    select p.id, p.status from scheduling.schedule_period p
    where p.business_id = ${businessId} and p.location_id = ${venue} and p.status <> 'superseded'
      and p.start_date <= ${date}::date and p.end_date >= ${date}::date
      and not exists (
        select 1 from scheduling.schedule_period q
        where q.business_id = p.business_id and q.location_id = p.location_id and q.status <> 'superseded'
          and q.start_date = p.start_date and q.end_date = p.end_date and q.version > p.version
      )
  `);
  if (rows.length > 1) return { error: 'period_overlap' };
  return { period: rows[0] ? { id: String(rows[0].id), status: String(rows[0].status) } : null };
}

/**
 * The period a write to this day goes to, made in the caller's transaction:
 * the day's draft, the next version of its published period, or a new one-day
 * period. Making it takes the location lock first, as `createPeriod` always
 * does; a period another request committed meanwhile is read again, not refused.
 */
export async function dayDraft(
  tx: Tx, access: TenantStaffAccess, venue: string, date: string, shiftId?: string,
): Promise<{ error: string } | { periodId: string; shiftId?: string }> {
  const day = await dayPeriod(tx, access.businessId, venue, date);
  if ('error' in day) return day;
  let period = day.period;
  if (!period) {
    if (shiftId) return { error: 'not_found' };
    const created = await createPeriodIn(tx, access, { locationId: venue, startDate: date, endDate: date });
    if (!('error' in created)) return { periodId: created.period.id };
    const again = await dayPeriod(tx, access.businessId, venue, date);
    if ('error' in again) return again;
    if (!again.period) return created;
    period = again.period;
  }
  if (period.status === 'draft') return { periodId: period.id, shiftId };
  if (period.status !== 'published') return { error: 'calendar_busy' };
  const next = await createNextVersionIn(tx, access, period.id, shiftId);
  if ('error' in next) return next;
  if (shiftId && !next.shiftId) return { error: 'review_stale' };
  return { periodId: next.period.id, shiftId: next.shiftId ?? undefined };
}

/**
 * Explicit assignment is the first write, and the only one: the day's draft,
 * its missing staffing positions, the position and the assignment commit
 * together, or a refusal rolls them all back, so nothing is left behind, not
 * even a draft for a published day.
 */
export async function assignCalendarPosition(request: OwnerRequest, body: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  if (!inLocationScope(access, v.venue)) return { error: 'forbidden' } as const;
  const locate = async (tx: Tx, periodId: string, shiftId?: string): Promise<{ error: string } | { shiftId: string; created?: boolean }> => {
    if (shiftId) {
      const [own] = await tx.select({ id: shift.id }).from(shift)
        .where(and(eq(shift.id, shiftId), eq(shift.periodId, periodId), eq(shift.businessId, access.businessId)));
      return own ? { shiftId } : { error: 'review_stale' };
    }
    const [tenant] = await tx.select({ zone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
    const [ownedRole] = await tx.select({ id: role.id }).from(role).where(and(eq(role.id, v.roleId), eq(role.businessId, access.businessId)));
    if (!ownedRole) return { error: 'unknown_role' };
    const at = instants(v, tenant.zone);
    if (!at) return { error: 'invalid_request' };
    const { start, end } = at;
    const range = `[${start.toISOString()},${end.toISOString()})`;
    const { rows } = await tx.execute(sql`
      select s.id, a.employee_id from scheduling.shift s
      left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      where s.business_id = ${access.businessId} and s.period_id = ${periodId}
        and s.role_id = ${v.roleId} and s.time_range = ${range}::tstzrange order by s.id
    `);
    const open = rows.find(row => row.employee_id === null);
    if (open) return { shiftId: String(open.id) };
    if (v.demand) {
      const demand = (await staffingSlots(tx, access.businessId, v.venue, v.date, v.date)).find(s => s.roleId === v.roleId && s.startsAt === start.getTime() && s.endsAt === end.getTime());
      if (!demand || rows.length >= demand.headcount) return { error: 'review_stale' };
    }
    const [created] = await tx.insert(shift).values({ businessId: access.businessId, periodId,
      locationId: v.venue, roleId: v.roleId, timeRange: range, isManualOverride: true,
      breakMinutes: ruleBreak(access.businessId, sql`${range}::tstzrange`) }).returning({ id: shift.id });
    return { shiftId: created.id, created: true };
  };
  let saved;
  try {
    saved = await withTenantContext(access.businessId, async tx => {
      const originalHolder = v.shiftId ? (await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${v.shiftId}`)).rows[0]?.employee_id ?? null : null;
      const people = [...new Set([v.employeeId, originalHolder].filter((id): id is string => typeof id === 'string'))].sort();
      for (const id of people) await tx.execute(sql`select id from public.employee where business_id=${access.businessId} and id=${id} for update`);
      const draft = await dayDraft(tx, access, v.venue, v.date, v.shiftId);
      if ('error' in draft) throw new Rollback(draft);
      if (!await lockStaffingLocation(tx, access.businessId, v.venue)) throw new Rollback({ error: 'not_found' });
      // Held through the write: publish and generation claim this row too.
      const [period] = await tx.select({ status: schedulePeriod.status }).from(schedulePeriod)
        .where(and(eq(schedulePeriod.id, draft.periodId), eq(schedulePeriod.businessId, access.businessId))).for('update');
      if (period?.status !== 'draft') throw new Rollback({ error: 'period_not_draft' });
      const materialized = await materializeCalendarDemand(tx, access.businessId, draft.periodId, v.venue, v.date);
      const located = await locate(tx, draft.periodId, draft.shiftId);
      if ('error' in located) throw new Rollback(located);
      await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and id=${located.shiftId} for update`);
      const holder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${located.shiftId}`);
      if (v.shiftId && (holder.rows[0]?.employee_id ?? null) !== originalHolder) throw new Rollback({ error: !v.replace && holder.rows[0] ? 'shift_already_filled' : 'changed' });
      const afterMaterialize = await historySnapshots(tx, access.businessId, draft.periodId);
      const before = afterMaterialize.filter(row => !materialized.includes(row.id) && !(located.created && row.id === located.shiftId));
      const assigned = await assignInDraft(tx, access, draft.periodId, located.shiftId, v.employeeId, !v.replace, v.acknowledge ?? []);
      if ('error' in assigned) throw new Rollback(assigned);
      const history = await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, draft.periodId), new Set([...materialized, located.shiftId])));
      return { shiftId: located.shiftId, assigned, history };
    });
  } catch (error) {
    const refused = error instanceof Rollback ? error.result
      : isOverlapViolation(error) ? { error: 'shift_overlap' } : null;
    if (!refused) throw error;
    // An existing shift is still there to open in the panel ("Open details").
    const current = v.shiftId ? await readCalendarDay(request, { venue: v.venue, date: v.date, shiftId: v.shiftId }) : null;
    return { ...refused, ...(current && !('error' in current) ? { prepared: current } : {}) };
  }
  const current = await readCalendarDay(request, { venue: v.venue, date: v.date, shiftId: saved.shiftId });
  return { ...saved.assigned, history: saved.history, ...(!('error' in current) ? { prepared: current } : {}) };
}

/**
 * Puts a published shift the day's draft removed back into that draft, with
 * its location, role, exact times and holder, so the review stops listing it;
 * `open` leaves it without a holder for someone else. One write:
 * a refusal rolls it all back.
 *
 * The request names the published shift, and the write is refused as
 * `changed` unless the review's own diff still lists that shift as removed
 * when the draft is locked: restored, re-added, published or discarded
 * meanwhile. A day without a draft shows its published version whole, so it
 * has nothing to restore and no draft is made for it. Putting the holder back
 * is an assignment, under its rules contract.
 */
export async function restoreCalendarShift(request: OwnerRequest, body: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = restore.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  if (!inLocationScope(access, v.venue)) return { error: 'forbidden' } as const;
  let saved;
  try {
    saved = await withTenantContext(access.businessId, async tx => {
      const { rows: [published] } = await tx.execute(sql`
        select s.period_id, p.status, p.start_date::text as start_date, p.end_date::text as end_date
        from scheduling.shift s
        join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
        where s.id = ${v.shiftId} and s.business_id = ${access.businessId} and s.location_id = ${v.venue}
      `);
      if (!published) throw new Rollback({ error: 'not_found' });
      // Erasure and swap decisions take employee rows before schedule rows.
      if (v.expectedEmployeeId) {
        const holder = await tx.execute(sql`select id from public.employee where id = ${v.expectedEmployeeId} and business_id = ${access.businessId} and erased_at is null for update`);
        if (!holder.rows.length) throw new Rollback({ error: 'changed' });
      }
      const day = await dayPeriod(tx, access.businessId, v.venue, v.date);
      if ('error' in day) throw new Rollback(day);
      if (day.period && day.period.status !== 'draft' && day.period.status !== 'published') throw new Rollback({ error: 'calendar_busy' });
      if (day.period?.status !== 'draft') throw new Rollback({ error: 'changed' });
      // Held through the write: publish, discard and generation claim this row too.
      const [draft] = await tx.select({ status: schedulePeriod.status, startDate: schedulePeriod.startDate, endDate: schedulePeriod.endDate })
        .from(schedulePeriod).where(and(eq(schedulePeriod.id, day.period.id), eq(schedulePeriod.businessId, access.businessId))).for('update');
      if (draft?.status !== 'draft' || published.status !== 'published'
        || published.start_date !== draft.startDate || published.end_date !== draft.endDate) throw new Rollback({ error: 'changed' });
      // Swap/claim decisions lock the published shift before changing its holder.
      // Read again after that lock: never restore a stale card's former holder.
      const source = await tx.execute(sql`
        select p.status, (lower(s.time_range) at time zone b.time_zone)::date::text as date,
               a.employee_id,
               not exists (select 1 from scheduling.schedule_period newer
                 where newer.business_id=p.business_id and newer.location_id=p.location_id
                   and newer.start_date=p.start_date and newer.end_date=p.end_date
                   and newer.status='published' and newer.version>p.version) as latest
        from scheduling.shift s
        join scheduling.schedule_period p on p.id=s.period_id and p.business_id=s.business_id
        join public.business b on b.id=s.business_id
        left join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
        where s.id=${v.shiftId} and s.business_id=${access.businessId} and s.location_id=${v.venue}
        for update of s
      `);
      // Under READ COMMITTED the assignment is read again after waiting for the shift lock.
      const current = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${v.shiftId}`);
      if (!source.rows.length || source.rows[0].status !== 'published' || source.rows[0].latest !== true
        || source.rows[0].date !== v.date || (current.rows[0]?.employee_id ?? null) !== v.expectedEmployeeId)
        throw new Rollback({ error: 'changed' });
      // The review matches by slot, so this slot on both sides is all its answer depends on.
      const { rows } = await tx.execute(sql`
        select s.id, s.period_id, s.location_id, s.role_id, s.is_manual_override, s.break_minutes, a.employee_id,
          extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at
        from scheduling.shift o
        join scheduling.shift s on s.business_id = o.business_id and s.location_id = o.location_id
          and s.role_id = o.role_id and s.time_range = o.time_range and s.period_id in (${day.period.id}, o.period_id)
        left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
        where o.id = ${v.shiftId} and o.business_id = ${access.businessId}
      `);
      const side = (periodId: string): DiffShiftRow[] => rows.filter(r => String(r.period_id) === periodId).map(r => ({
        shiftId: String(r.id), locationId: String(r.location_id), roleId: String(r.role_id),
        start: new Date(Number(r.starts_at) * 1000), end: new Date(Number(r.ends_at) * 1000), breakMinutes: Number(r.break_minutes),
        employeeId: r.employee_id == null ? null : String(r.employee_id), isManualOverride: Boolean(r.is_manual_override),
      }));
      // Read after the lock, so the holder is the one the diff saw.
      const removed = diffShifts(side(day.period.id), side(String(published.period_id))).removed.find(r => r.shiftId === v.shiftId);
      if (!removed) throw new Rollback({ error: 'changed' });
      const before = await historySnapshots(tx, access.businessId, day.period.id);
      // A manual edit like any other (§3.1 step 3), so the next run leaves it alone.
      // The published shift's lineage comes back with it, so its history carries on.
      const { rows: [created] } = await tx.execute(sql`
        insert into scheduling.shift (business_id, period_id, location_id, role_id, time_range, is_manual_override, note, lineage_id, break_minutes)
        select business_id, ${day.period.id}, location_id, role_id, time_range, true, note, lineage_id, break_minutes
        from scheduling.shift where id = ${v.shiftId} and business_id = ${access.businessId}
        returning id
      `);
      const shiftId = String(created.id);
      if (v.open || !removed.employeeId) return { shiftId, warnings: [] as DraftWarning[], history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, day.period.id), new Set([shiftId])), true) };
      const assigned = await assignInDraft(tx, access, day.period.id, shiftId, removed.employeeId, false, v.acknowledge ?? []);
      if ('error' in assigned) throw new Rollback(assigned);
      // Exactly as published: a reminder already sent for it is not sent again (copyShifts does the same).
      await tx.execute(sql`
        update scheduling.shift_assignment a set reminded_at = o.reminded_at
        from scheduling.shift_assignment o
        where a.shift_id = ${shiftId} and a.business_id = ${access.businessId}
          and o.shift_id = ${v.shiftId} and o.business_id = ${access.businessId}
      `);
      return { shiftId, warnings: assigned.warnings, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, day.period.id), new Set([shiftId])), true) };
    });
  } catch (error) {
    const refused = error instanceof Rollback ? error.result
      : isOverlapViolation(error) ? { error: 'shift_overlap' } : null;
    if (!refused) throw error;
    return refused;
  }
  // "Assign someone else" opens the panel on the restored shift.
  const current = await readCalendarDay(request, { venue: v.venue, date: v.date, shiftId: saved.shiftId });
  return { ...saved, ...(!('error' in current) ? { prepared: current } : {}) };
}

/**
 * The rules check an assignment would run, for a shift that need not exist yet,
 *so the person picker can name each person's broken rule before
 * the first save. It reads the day's draft or published version, the context a
 * parallel draft would copy; a day with neither gets the one-day period the
 * write would make, made the same way inside a transaction that is always
 * rolled back, because the rules take their accounting window from a period.
 * Nothing is written.
 */
export async function checkCalendarPosition(request: OwnerRequest, query: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = check.safeParse(query);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  if (!inLocationScope(access, v.venue)) return { error: 'forbidden' } as const;
  try {
    return await withTenantContext(access.businessId, async tx => {
      const [tenant] = await tx.select({ zone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
      const at = instants(v, tenant.zone);
      if (!at) return { error: 'invalid_request' } as const;
      // The break the shift would take when planned, so the hours it adds are the ones it will pay (ADR 0059).
      const range = `[${at.start.toISOString()},${at.end.toISOString()})`;
      const { rows: [rule] } = await tx.execute(sql`select ${ruleBreak(access.businessId, sql`${range}::tstzrange`)} as minutes`);
      const target = { locationId: v.venue, roleId: v.roleId, interval: { ...at, breakMinutes: Number(rule.minutes) } };
      const shiftAt = { startsAt: at.start.getTime(), endsAt: at.end.getTime() };
      const day = await dayPeriod(tx, access.businessId, v.venue, v.date);
      if ('error' in day) return day;
      let period = day.period;
      if (!period) {
        const created = await createPeriodIn(tx, access, { locationId: v.venue, startDate: v.date, endDate: v.date });
        if (!('error' in created)) throw new Unsaved({ precheck: await precheckTarget(tx, access, created.period.id, target), ...shiftAt });
        // A first save committed while this check waited for the location.
        const again = await dayPeriod(tx, access.businessId, v.venue, v.date);
        if ('error' in again) return again;
        if (!again.period) return created;
        period = again.period;
      }
      if (period.status !== 'draft' && period.status !== 'published') return { error: 'calendar_busy' } as const;
      return { precheck: await precheckTarget(tx, access, period.id, target), ...shiftAt };
    });
  } catch (error) {
    if (error instanceof Unsaved) return error.result;
    throw error;
  }
}
