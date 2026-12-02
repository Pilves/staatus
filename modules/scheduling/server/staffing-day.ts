import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { tenantStaffAccess, inLocationScope, type OwnerRequest } from './access';
import { dayDraft, dayPeriod } from './calendar-assignment';
import { staffingSlots, materializeCalendarDemand } from './calendar-demand';
import { historyChanges, historyHasDependents, historySnapshots, recordHistory, type NeedStep } from './calendar-history-snapshot';
import { lockStaffingDayPeriod, lockStaffingLocation, weeklyDayFingerprint } from './staffing-day-lock';
import { fromLocal, localParts } from '../rules/zoned';

const uuid = z.string().regex(uuidPattern);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const window = z.object({ startTime: time, endTime: time, headcount: z.number().int().min(0).max(999) }).strict();
// A weekly/seasonal sum may exceed the per-override limit.
const observedWindow = window.extend({ headcount: z.number().int().min(0), weekly: z.number().int().min(0), overridden: z.boolean() }).strict();
const input = z.object({ venue: uuid, date: isoDateValue, roleId: uuid,
  expected: z.array(observedWindow).max(1000),
  previous: z.object({ startTime: time, endTime: time }).strict().nullable().optional(),
  next: window.optional(),
}).strict().refine(v => !v.next || v.next.startTime < v.next.endTime)
  .refine(v => !v.previous || v.previous.startTime < v.previous.endTime);
class Refusal extends Error { constructor(readonly code: string) { super(code); } }
type Window = z.infer<typeof window>;
const key = (w: Pick<Window, 'startTime' | 'endTime'>) => `${w.startTime}:${w.endTime}`;
const sorted = (windows: Window[]) => [...windows].sort((a, b) => key(a).localeCompare(key(b)));

/** One date's staffing configuration and the draft positions it affects commit together. */
export async function changeStaffingDay(request: OwnerRequest, body: unknown, reset = false) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success || (!reset && (parsed.data.previous === undefined || !parsed.data.next))) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  if (!inLocationScope(access, v.venue)) return { error: 'forbidden' } as const;
  try {
    return await withTenantContext(access.businessId, async tx => {
      const tenant = await tx.execute(sql`select time_zone, (now() at time zone time_zone)::date::text as today from public.business where id=${access.businessId}`);
      if (!tenant.rows.length || v.date < String(tenant.rows[0].today)) throw new Refusal('invalid_request');
      const zone = String(tenant.rows[0].time_zone);
      // Creating or copying a day may take employee locks; dayDraft does that
      // before its location lock, and all resulting writes stay in this tx.
      let periodId: string | null = null;
      if (!reset) {
        const draft = await dayDraft(tx, access, v.venue, v.date);
        if ('error' in draft) throw new Refusal(draft.error);
        periodId = draft.periodId;
      }
      if (!await lockStaffingLocation(tx, access.businessId, v.venue)) throw new Refusal('not_found');
      const role = await tx.execute(sql`select id from public.role where business_id=${access.businessId} and id=${v.roleId} for key share`);
      if (!role.rows.length) throw new Refusal('unknown_role');
      const day = await dayPeriod(tx, access.businessId, v.venue, v.date);
      if ('error' in day) throw new Refusal(day.error);
      if (reset && day.period?.status === 'draft') periodId = day.period.id;
      if (day.period && !['draft', 'published', ...(reset ? ['idle'] : [])].includes(day.period.status)) throw new Refusal('calendar_busy');
      if (periodId && (day.period?.id !== periodId || day.period.status !== 'draft')) throw new Refusal('changed');
      if (reset && day.period?.status === 'idle') {
        const idle = await tx.execute(sql`select id from scheduling.schedule_period where business_id=${access.businessId}
          and id=${day.period.id} and location_id=${v.venue} and status='idle' for update`);
        if (!idle.rows.length) throw new Refusal('changed');
        await lockStaffingDayPeriod(tx, access.businessId, day.period.id);
      }
      if (periodId) {
        const locked = await tx.execute(sql`select id from scheduling.schedule_period where business_id=${access.businessId}
          and id=${periodId} and location_id=${v.venue} and status='draft' for update`);
        if (!locked.rows.length) throw new Refusal('changed');
        await lockStaffingDayPeriod(tx, access.businessId, periodId);
      }
      const current = (await staffingSlots(tx, access.businessId, v.venue, v.date, v.date))
        .filter(s => s.roleId === v.roleId).map(s => ({ startTime: s.startTime, endTime: s.endTime, headcount: s.headcount, weekly: s.weekly, overridden: s.overridden }));
      if (JSON.stringify(sorted(current)) !== JSON.stringify(sorted(v.expected))) throw new Refusal('changed');
      if (!reset && v.previous && !current.some(w => key(w) === key(v.previous!))) throw new Refusal('changed');
      if (!reset && v.next && current.some(w => (!v.previous || key(w) !== key(v.previous))
        && w.headcount > 0 && w.startTime < v.next!.endTime && w.endTime > v.next!.startTime)) throw new Refusal('overlapping_window');
      if (periodId) {
        // Lock shifts in stable order, then re-read holders in a fresh statement.
        await tx.execute(sql`select s.id from scheduling.shift s join public.business b on b.id=s.business_id
          where s.business_id=${access.businessId} and s.period_id=${periodId} and s.role_id=${v.roleId}
            and (lower(s.time_range) at time zone b.time_zone)::date=${v.date}::date order by s.id for update of s`);
      }
      const oldRows = await tx.execute(sql`select to_char(start_time,'HH24:MI') as start_time,to_char(end_time,'HH24:MI') as end_time,headcount
        from scheduling.staffing_day_override where business_id=${access.businessId} and location_id=${v.venue}
          and date=${v.date}::date and role_id=${v.roleId} order by start_time,end_time for update`);
      const beforeNeeds = new Map(oldRows.rows.map(r => [`${r.start_time}:${r.end_time}`, Number(r.headcount)]));
      const before = periodId ? await historySnapshots(tx, access.businessId, periodId) : [];
      if (reset) {
        await tx.execute(sql`delete from scheduling.staffing_day_override where business_id=${access.businessId}
          and location_id=${v.venue} and date=${v.date}::date and role_id=${v.roleId}`);
      } else {
        const previous = v.previous, next = v.next!;
        const upsert = async (w: Window) => {
          const weekly = await tx.execute(sql`select coalesce(sum(headcount),0)::int as n from scheduling.staffing_target
            where business_id=${access.businessId} and location_id=${v.venue} and role_id=${v.roleId}
              and weekday=extract(isodow from ${v.date}::date)::int
              and (effective_from is null or effective_from <= ${v.date}::date)
              and (effective_to is null or effective_to >= ${v.date}::date)
              and start_time=${w.startTime}::time and end_time=${w.endTime}::time`);
          if (Number(weekly.rows[0].n) === w.headcount) return tx.execute(sql`delete from scheduling.staffing_day_override
            where business_id=${access.businessId} and location_id=${v.venue} and date=${v.date}::date and role_id=${v.roleId}
              and start_time=${w.startTime}::time and end_time=${w.endTime}::time`);
          return tx.execute(sql`insert into scheduling.staffing_day_override
            (business_id,location_id,date,role_id,start_time,end_time,headcount)
            values (${access.businessId},${v.venue},${v.date}::date,${v.roleId},${w.startTime}::time,${w.endTime}::time,${w.headcount})
            on conflict (business_id,location_id,date,role_id,start_time,end_time) do update set headcount=excluded.headcount,updated_at=now()`);
        };
        if (previous && key(previous) !== key(next)) await upsert({ ...previous, headcount: 0 });
        await upsert(next);
      }
      const afterRows = await tx.execute(sql`select to_char(start_time,'HH24:MI') as start_time,to_char(end_time,'HH24:MI') as end_time,headcount
        from scheduling.staffing_day_override where business_id=${access.businessId} and location_id=${v.venue}
          and date=${v.date}::date and role_id=${v.roleId} order by start_time,end_time`);
      const afterNeeds = new Map(afterRows.rows.map(r => [`${r.start_time}:${r.end_time}`, Number(r.headcount)]));
      const needs: NeedStep[] = [];
      const baseline = await weeklyDayFingerprint(tx, access.businessId, v.venue, v.roleId, v.date);
      const overridesBefore = JSON.stringify([...beforeNeeds.entries()]);
      const overridesAfter = JSON.stringify([...afterNeeds.entries()]);
      if (periodId) for (const k of [...new Set([...beforeNeeds.keys(), ...afterNeeds.keys()])].sort()) {
        const a = beforeNeeds.get(k) ?? null, b = afterNeeds.get(k) ?? null;
        if (a !== b) {
          const startTime = k.slice(0, 5), endTime = k.slice(6);
          needs.push({ periodId, locationId: v.venue, date: v.date, roleId: v.roleId,
            startTime, endTime, before: a, after: b, baseline, overridesBefore, overridesAfter });
        }
      }
      if (periodId) {
        const effective = (await staffingSlots(tx, access.businessId, v.venue, v.date, v.date)).filter(s => s.roleId === v.roleId);
        // Every removed position must be unassigned and demand-origin. Assigned
        // and manual positions stay, even when they exceed the new need.
        const changed = new Set(needs.map(n => key(n)));
        const affected = new Map(current.filter(w => changed.has(key(w))).map(w => [key(w), w]));
        for (const w of effective.filter(w => changed.has(key(w)))) affected.set(key(w), w);
        for (const w of affected.values()) {
          const desired = effective.find(n => key(n) === key(w))?.headcount ?? 0;
          const was = current.find(n => key(n) === key(w))?.headcount ?? 0;
          const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
          const start = fromLocal(v.date, toMinutes(w.startTime), zone), end = fromLocal(v.date, toMinutes(w.endTime), zone);
          if (end <= start || localParts(start, zone).date !== v.date || localParts(end, zone).date !== v.date || localParts(start, zone).minutes !== toMinutes(w.startTime) || localParts(end, zone).minutes !== toMinutes(w.endTime)) throw new Refusal('invalid_request');
          const range = `[${start.toISOString()},${end.toISOString()})`;
          const shifts = await tx.execute(sql`select s.id,s.is_manual_override,s.note,a.shift_id is not null as assigned
            from scheduling.shift s left join scheduling.shift_assignment a on a.business_id=s.business_id and a.shift_id=s.id
            where s.business_id=${access.businessId} and s.period_id=${periodId} and s.role_id=${v.roleId} and s.time_range=${range}::tstzrange
            order by s.id`);
          const removable = shifts.rows.filter(r => r.assigned !== true && r.is_manual_override === false && r.note == null)
            .slice(0, Math.min(Math.max(0, was - desired), Math.max(0, shifts.rows.length - desired)));
          for (const row of removable) {
            const id = String(row.id);
            if (await historyHasDependents(tx, access.businessId, id)) throw new Refusal('changed');
            await tx.execute(sql`delete from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${id}`);
          }
        }
        await materializeCalendarDemand(tx, access.businessId, periodId, v.venue, v.date);
        const history = await recordHistory(tx, access.businessId, access.userId,
          historyChanges(before, await historySnapshots(tx, access.businessId, periodId)), false, needs);
        return { ok: true as const, history };
      }
      return { ok: true as const, history: { id: null, steps: [] } };
    });
  } catch (error) {
    if (error instanceof Refusal) return { error: error.code };
    throw error;
  }
}
