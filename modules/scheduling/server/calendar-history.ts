import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { isOverlapViolation } from '@/db/tx';
import { uuidPattern } from '@/lib/people/input';
import { inLocationScope, readableEmployee, tenantStaffAccess, type OwnerRequest } from './access';
import { acknowledgeInput, assignInDraft } from './draft';
import { historyChanges, historySnapshots, historyHasDependents, type HistorySnapshot, type HistoryStep, type NeedStep } from './calendar-history-snapshot';
import { recordShiftChanges } from './shift-changes';
import { lockStaffingDayPeriod, lockStaffingLocation, weeklyDayFingerprint } from './staffing-day-lock';

const input = z.object({ ids: z.array(z.string().regex(uuidPattern)).min(1).max(50), direction: z.enum(['undo', 'redo']), acknowledge: acknowledgeInput }).strict();
class Refusal extends Error { constructor(readonly result: { error: string; warnings?: string[] }) { super(result.error); } }

/** Replay only server-authored history records belonging to this tenant and user. */
export async function applyCalendarHistory(request: OwnerRequest, body: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success || new Set(parsed.data.ids).size !== parsed.data.ids.length) return { error: 'invalid_request' } as const;
  const { ids, direction, acknowledge = [] } = parsed.data;
  try {
    return await withTenantContext(access.businessId, async tx => {
      const steps: HistoryStep[] = [];
      const records = new Map<string, HistoryStep[]>();
      const needRecords = new Map<string, NeedStep[]>();
      const needs: NeedStep[] = [];
      for (const id of [...ids].sort()) {
        const { rows } = await tx.execute(sql`select steps,needs,applied from scheduling.calendar_history where business_id=${access.businessId} and user_id=${access.userId} and id=${id} and last_seen_at >= now() - interval '8 days'`);
        if (!rows.length || rows[0].applied !== (direction === 'undo')) throw new Refusal({ error: 'changed' });
        const pair = rows[0].steps as HistoryStep[];
        records.set(id, pair);
        const needPair = (rows[0].needs ?? []) as NeedStep[];
        needRecords.set(id, needPair);
        needs.push(...(direction === 'undo' ? needPair.toReversed().map(n => ({ ...n, before: n.after, after: n.before,
          overridesBefore: n.overridesAfter, overridesAfter: n.overridesBefore })) : needPair));
        steps.push(...(direction === 'undo' ? pair.toReversed().map(s => ({ before: s.after, after: s.before })) : pair));
      }
      const seen = new Set<string>();
      for (const step of steps) {
        const row = step.before ?? step.after;
        if (!row || seen.has(row.id) || !inLocationScope(access, row.locationId)) throw new Refusal({ error: 'changed' });
        seen.add(row.id);
      }
      const employees = [...new Set(steps.flatMap(s => [s.before?.employeeId, s.after?.employeeId].filter((v): v is string => !!v)))].sort();
      for (const id of employees) if (await readableEmployee(tx, access, id) !== 'ok') throw new Refusal({ error: 'changed' });
      // Erasure takes employee rows before deleting history; lock and re-read the
      // authority only after those rows so the two operations cannot deadlock.
      for (const id of [...ids].sort()) {
        const { rows } = await tx.execute(sql`select steps,needs,applied from scheduling.calendar_history where business_id=${access.businessId} and user_id=${access.userId} and id=${id} and last_seen_at >= now() - interval '8 days' for update`);
        if (!rows.length || rows[0].applied !== (direction === 'undo') || !isDeepStrictEqual(rows[0].steps, records.get(id)) || !isDeepStrictEqual(rows[0].needs ?? [], needRecords.get(id))) throw new Refusal({ error: 'changed' });
      }
      const needKeys = new Set<string>();
      for (const need of needs) {
        const key = `${need.locationId}:${need.date}:${need.roleId}:${need.startTime}:${need.endTime}`;
        if (needKeys.has(key) || !inLocationScope(access, need.locationId)) throw new Refusal({ error: 'changed' });
        needKeys.add(key);
      }
      const venues = needs.length ? [...needs.map(n => n.locationId), ...steps.map(s => (s.before ?? s.after)!.locationId)] : [];
      for (const venue of [...new Set(venues)].sort())
        if (!await lockStaffingLocation(tx, access.businessId, venue)) throw new Refusal({ error: 'changed' });
      const periods = [...new Set([...steps.map(s => (s.before ?? s.after)!.periodId), ...needs.map(n => n.periodId)])].sort();
      for (const id of periods) {
        const { rows } = await tx.execute(sql`select location_id,status from scheduling.schedule_period where business_id=${access.businessId} and id=${id} for update`);
        if (!rows.length || rows[0].status !== 'draft' || !inLocationScope(access, String(rows[0].location_id))) throw new Refusal({ error: 'changed' });
        if (needs.some(n => n.periodId === id && n.locationId !== rows[0].location_id)) throw new Refusal({ error: 'changed' });
      }
      for (const id of [...new Set(needs.map(n => n.periodId))].sort()) await lockStaffingDayPeriod(tx, access.businessId, id);
      for (const id of [...seen].sort()) await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and id=${id} for update`);
      const observedDays = new Map<string, string>();
      for (const n of needs) {
        if (await weeklyDayFingerprint(tx, access.businessId, n.locationId, n.roleId, n.date) !== n.baseline) throw new Refusal({ error: 'changed' });
        const dayKey = `${n.locationId}:${n.date}:${n.roleId}`;
        if (!observedDays.has(dayKey)) {
          const dayRows = await tx.execute(sql`select to_char(start_time,'HH24:MI') as start_time,to_char(end_time,'HH24:MI') as end_time,headcount
            from scheduling.staffing_day_override where business_id=${access.businessId} and location_id=${n.locationId}
              and date=${n.date}::date and role_id=${n.roleId} order by start_time,end_time for update`);
          observedDays.set(dayKey, JSON.stringify(dayRows.rows.map(r => [`${r.start_time}:${r.end_time}`, Number(r.headcount)])));
        }
        if (observedDays.get(dayKey) !== n.overridesBefore) throw new Refusal({ error: 'changed' });
        const { rows } = await tx.execute(sql`select headcount from scheduling.staffing_day_override
          where business_id=${access.businessId} and location_id=${n.locationId} and date=${n.date}::date and role_id=${n.roleId}
            and start_time=${n.startTime}::time and end_time=${n.endTime}::time for update`);
        if ((rows.length ? Number(rows[0].headcount) : null) !== n.before) throw new Refusal({ error: 'changed' });
      }
      const current = new Map<string, HistorySnapshot>();
      for (const id of periods) for (const row of await historySnapshots(tx, access.businessId, id)) current.set(row.id, row);
      for (const step of steps) {
        const target = (step.before ?? step.after)!;
        if (!isDeepStrictEqual(current.get(target.id) ?? null, step.before)) throw new Refusal({ error: 'changed' });
      }
      for (const n of needs) {
        if (n.after === null) await tx.execute(sql`delete from scheduling.staffing_day_override where business_id=${access.businessId}
          and location_id=${n.locationId} and date=${n.date}::date and role_id=${n.roleId} and start_time=${n.startTime}::time and end_time=${n.endTime}::time`);
        else await tx.execute(sql`insert into scheduling.staffing_day_override (business_id,location_id,date,role_id,start_time,end_time,headcount)
          values (${access.businessId},${n.locationId},${n.date}::date,${n.roleId},${n.startTime}::time,${n.endTime}::time,${n.after})
          on conflict (business_id,location_id,date,role_id,start_time,end_time) do update set headcount=excluded.headcount,updated_at=now()`);
      }
      for (const { before } of steps) if (before?.employeeId) await tx.execute(sql`delete from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${before.id}`);
      for (const { before, after } of steps) {
        if (!after && before) { if (await historyHasDependents(tx, access.businessId, before.id)) throw new Refusal({ error: 'changed' }); await tx.execute(sql`delete from scheduling.shift where business_id=${access.businessId} and id=${before.id} and period_id=${before.periodId}`); continue; }
        if (!after) continue;
        const range = `[${new Date(after.startsAt).toISOString()},${new Date(after.endsAt).toISOString()})`;
        // A record stored before breaks existed (ADR 0059) carries none.
        if (!before) {
          // Back in its own lineage, so its change history carries on; a step stored before lineage existed draws a new one.
          const inserted = await tx.execute(sql`insert into scheduling.shift (id,business_id,period_id,location_id,role_id,time_range,is_manual_override,note,lineage_id,break_minutes) values (${after.id},${access.businessId},${after.periodId},${after.locationId},${after.roleId},${range}::tstzrange,${after.isManualOverride},${after.note ?? null},coalesce(${after.lineageId ?? null}::uuid,gen_random_uuid()),${after.breakMinutes ?? 0}) on conflict do nothing returning id`);
          if (!inserted.rows.length) throw new Refusal({ error: 'changed' });
        } else await tx.execute(sql`update scheduling.shift set time_range=${range}::tstzrange,is_manual_override=${after.isManualOverride},note=${after.note ?? null},break_minutes=${after.breakMinutes ?? 0} where business_id=${access.businessId} and id=${after.id} and period_id=${after.periodId}`);
      }
      for (const { after } of steps) if (after) {
        if (after.employeeId) {
          const result = await assignInDraft(tx, access, after.periodId, after.id, after.employeeId, false, acknowledge);
          if ('error' in result) throw new Refusal(result);
          await tx.execute(sql`update scheduling.shift_assignment set id=${after.assignmentId}::uuid,assigned_at=${after.assignedAt}::timestamptz,reminded_at=${after.remindedAt}::timestamptz where business_id=${access.businessId} and shift_id=${after.id}`);
          await tx.execute(sql`update scheduling.shift set is_manual_override=${after.isManualOverride} where business_id=${access.businessId} and id=${after.id}`);
        }
        await tx.execute(sql`delete from scheduling.unfilled_shift where business_id=${access.businessId} and shift_id=${after.id}`);
        if (after.unfilled) { const u = after.unfilled; await tx.execute(sql`insert into scheduling.unfilled_shift (business_id,shift_id,eligibility,availability,minor,daily_rest,weekly_rest,night_work,max_hours) values (${access.businessId},${after.id},${u.eligibility},${u.availability},${u.minor},${u.dailyRest},${u.weeklyRest},${u.nightWork ?? 0},${u.maxHours})`); }
      }
      // A replay is a draft write like any other: record what it changed, read back as written.
      const applied: HistorySnapshot[] = [];
      for (const id of periods) applied.push(...await historySnapshots(tx, access.businessId, id));
      await recordShiftChanges(tx, access.businessId, access.userId, historyChanges([...current.values()], applied, seen));
      for (const id of ids) await tx.execute(sql`update scheduling.calendar_history set applied=${direction === 'redo'} where business_id=${access.businessId} and user_id=${access.userId} and id=${id}`);
      return { ok: true as const };
    });
  } catch (error) {
    if (error instanceof Refusal) return error.result;
    if (isOverlapViolation(error)) return { error: 'shift_overlap' } as const;
    throw error;
  }
}
