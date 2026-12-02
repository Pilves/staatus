import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { isOverlapViolation } from '@/db/tx';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { inLocationScope, readableEmployee, tenantStaffAccess, type OwnerRequest } from './access';
import { acknowledgeInput, assignInDraft } from './draft';
import { fromLocal, localParts } from '../rules/zoned';
import { addDays } from './schedule-view';
import { materializeCalendarDemand } from './calendar-demand';
import { historyChanges, historySnapshots, historyHasDependents, recordHistory } from './calendar-history-snapshot';
import { fittingBreak } from './shift-break';
import { lockStaffingLocation } from './staffing-day-lock';
const uuid = z.string().regex(uuidPattern);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const input = z.object({ venue: uuid, source: z.object({ periodId: uuid, shiftId: uuid, employeeId: uuid.nullable(), roleId: uuid, startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }) }).strict(), destination: z.object({ periodId: uuid, date: isoDateValue, roleId: uuid, start: time, end: time, employeeId: uuid }).strict(), acknowledge: acknowledgeInput }).strict();
class Refusal extends Error { constructor(readonly result: { error: string; warnings?: string[] }) { super(result.error); } }

/** Cut/paste creates its destination and removes the original in one transaction. */
export async function cutCalendarShift(request: OwnerRequest, body: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const { venue, source, destination: d, acknowledge = [] } = parsed.data;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  try {
    return await withTenantContext(access.businessId, async tx => {
      for (const id of [...new Set([source.employeeId, d.employeeId].filter((v): v is string => !!v))].sort()) if (await readableEmployee(tx, access, id) !== 'ok') throw new Refusal({ error: 'changed' });
      if (!await lockStaffingLocation(tx, access.businessId, venue)) throw new Refusal({ error: 'not_found' });
      const periods = [...new Set([source.periodId, d.periodId])].sort();
      for (const id of periods) {
        const { rows } = await tx.execute(sql`select status,location_id,start_date::text,end_date::text from scheduling.schedule_period where business_id=${access.businessId} and id=${id} for update`);
        if (!rows.length || rows[0].status !== 'draft' || rows[0].location_id !== venue || (id === d.periodId && (d.date < String(rows[0].start_date) || d.date > String(rows[0].end_date)))) throw new Refusal({ error: 'changed' });
      }
      await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and id=${source.shiftId} for update`);
      const beforeSource = (await historySnapshots(tx, access.businessId, source.periodId)).find(s => s.id === source.shiftId);
      if (!beforeSource || beforeSource.roleId !== source.roleId || beforeSource.locationId !== venue || beforeSource.employeeId !== source.employeeId || beforeSource.startsAt !== new Date(source.startsAt).toISOString() || beforeSource.endsAt !== new Date(source.endsAt).toISOString()) throw new Refusal({ error: 'changed' });
      const { rows } = await tx.execute(sql`select b.time_zone from public.business b join public.role r on r.business_id=b.id where b.id=${access.businessId} and r.id=${d.roleId}`);
      if (!rows.length) throw new Refusal({ error: 'unknown_role' });
      const zone = String(rows[0].time_zone), minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      const endDate = d.end < d.start ? addDays(d.date, 1) : d.date;
      const start = fromLocal(d.date, minutes(d.start), zone), end = fromLocal(endDate, minutes(d.end), zone);
      if (end <= start || localParts(start, zone).date !== d.date || localParts(start, zone).minutes !== minutes(d.start) || localParts(end, zone).date !== endDate || localParts(end, zone).minutes !== minutes(d.end)) throw new Refusal({ error: 'invalid_request' });
      const range = `[${start.toISOString()},${end.toISOString()})`;
      const materialized = await materializeCalendarDemand(tx, access.businessId, d.periodId, venue, d.date);
      const open = await tx.execute(sql`select s.id from scheduling.shift s left join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id where s.business_id=${access.businessId} and s.period_id=${d.periodId} and s.role_id=${d.roleId} and s.time_range=${range}::tstzrange and s.id<>${source.shiftId} and a.shift_id is null order by s.id limit 1 for update of s`);
      let target = open.rows[0]?.id == null ? null : String(open.rows[0].id);
      const snapshots = await historySnapshots(tx, access.businessId, d.periodId);
      const beforeTarget = target && !materialized.includes(target) ? snapshots.find(s => s.id === target) ?? null : null;
      if (target && beforeTarget?.employeeId) throw new Refusal({ error: 'changed' });
      if (await historyHasDependents(tx, access.businessId, source.shiftId)) throw new Refusal({ error: 'changed' });
      const note = (await tx.execute(sql`select note from scheduling.shift where business_id=${access.businessId} and id=${source.shiftId}`)).rows[0]?.note ?? null;
      await tx.execute(sql`delete from scheduling.shift where business_id=${access.businessId} and period_id=${source.periodId} and id=${source.shiftId}`);
      // A move is the same shift: a shift made for it takes the source's lineage, so its history
      // carries on. An opening it fills keeps its own; one drawn from demand just now has none yet.
      if (!target) {
        // It also keeps its planned break while it fits (ADR 0059).
        const created = await tx.execute(sql`insert into scheduling.shift (business_id,period_id,location_id,role_id,time_range,is_manual_override,note,lineage_id,break_minutes) values (${access.businessId},${d.periodId},${venue},${d.roleId},${range}::tstzrange,true,${note},${beforeSource.lineageId},${fittingBreak(beforeSource.breakMinutes, sql`${range}::tstzrange`)}) returning id`);
        target = String(created.rows[0].id);
      } else {
        if (materialized.includes(target)) {
          await tx.execute(sql`update scheduling.shift set lineage_id=${beforeSource.lineageId} where business_id=${access.businessId} and id=${target}`);
        }
        if (note) {
          // A filled open shift keeps its own note; the moved one only fills a gap.
          await tx.execute(sql`update scheduling.shift set note=${note} where business_id=${access.businessId} and id=${target} and (note is null or note='')`);
        }
      }
      const assigned = await assignInDraft(tx, access, d.periodId, target, d.employeeId, true, acknowledge);
      if ('error' in assigned) throw new Refusal(assigned);
      const before = [beforeSource, ...(beforeTarget ? [beforeTarget] : [])];
      const after = (await historySnapshots(tx, access.businessId, d.periodId)).filter(s => s.id === target || materialized.includes(s.id));
      const history = await recordHistory(tx, access.businessId, access.userId, historyChanges(before, after));
      return { shift: assigned.shift, warnings: assigned.warnings, history };
    });
  } catch (error) {
    if (error instanceof Refusal) return error.result;
    if (isOverlapViolation(error)) return { error: 'shift_overlap' } as const;
    throw error;
  }
}
