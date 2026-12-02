import { sql } from 'drizzle-orm';
import { shift } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { GridShift } from './grid';
import { ruleBreak } from './shift-break';

/** Shared relation over a caller's `days(period_id, location_id, day)` CTE. */
export function dayNeeds(businessId: string) {
  return sql`
    weekly_needs as (
      select d.period_id, d.location_id, d.day, t.role_id, t.start_time, t.end_time, sum(t.headcount)::int as headcount
      from days d join scheduling.staffing_target t on t.business_id = ${businessId}
        and t.location_id = d.location_id and t.weekday = extract(isodow from d.day)::int
        and (t.effective_from is null or d.day >= t.effective_from)
        and (t.effective_to is null or d.day <= t.effective_to)
      group by d.period_id, d.location_id, d.day, t.role_id, t.start_time, t.end_time
    ),
    need_keys as (
      select period_id, location_id, day, role_id, start_time, end_time from weekly_needs
      union
      select d.period_id, d.location_id, d.day, o.role_id, o.start_time, o.end_time
      from days d join scheduling.staffing_day_override o on o.business_id = ${businessId}
        and o.location_id = d.location_id and o.date = d.day
    ),
    effective_needs as (
      select k.*, coalesce(o.headcount, w.headcount)::int as headcount, coalesce(w.headcount, 0)::int as weekly, o.headcount is not null as overridden
      from need_keys k
      left join weekly_needs w on w.period_id is not distinct from k.period_id and w.location_id = k.location_id
        and w.day = k.day and w.role_id = k.role_id and w.start_time = k.start_time and w.end_time = k.end_time
      left join scheduling.staffing_day_override o on o.business_id = ${businessId} and o.location_id = k.location_id
        and o.date = k.day and o.role_id = k.role_id and o.start_time = k.start_time and o.end_time = k.end_time
    )`;
}

/** Live demand is read-only. Existing positions, including manual ones, count as cover. */
export async function staffingSlots(tx: Tx, businessId: string, venue: string, from: string, to: string, includePast = false) {
  const { rows } = await tx.execute(sql`
    with days as (
      select null::uuid as period_id, ${venue}::uuid as location_id, d::date as day
      from generate_series(${from}::date::timestamp, ${to}::date::timestamp, interval '1 day') d
    ), ${dayNeeds(businessId)}
    select d.day::text as date, t.role_id, r.name as role_name,
      to_char(t.start_time, 'HH24:MI') as start_time, to_char(t.end_time, 'HH24:MI') as end_time,
      extract(epoch from ((d.day + t.start_time) at time zone b.time_zone)) * 1000 as starts_at,
      extract(epoch from ((d.day + t.end_time) at time zone b.time_zone)) * 1000 as ends_at,
      -- The break the shift would take when planned (ruleBreak, ADR 0059).
      case when ((d.day + t.end_time) at time zone b.time_zone) - ((d.day + t.start_time) at time zone b.time_zone)
        > make_interval(mins => b.break_after_minutes) then b.default_break_minutes else 0 end as break_minutes,
      t.headcount, t.weekly, t.overridden
    from public.business b
    join days d on true
    join effective_needs t on t.period_id is not distinct from d.period_id and t.location_id = d.location_id and t.day = d.day
    join public.role r on r.id = t.role_id and r.business_id = b.id
    where b.id = ${businessId} and (${includePast} or d.day >= (now() at time zone b.time_zone)::date)
    order by d.day, t.start_time, t.role_id
  `);
  return rows.map(row => ({
    date: String(row.date), roleId: String(row.role_id), roleName: String(row.role_name),
    startTime: String(row.start_time), endTime: String(row.end_time),
    startsAt: Number(row.starts_at), endsAt: Number(row.ends_at), breakMinutes: Number(row.break_minutes), headcount: Number(row.headcount), weekly: Number(row.weekly), overridden: row.overridden === true,
  }));
}
export async function calendarDemand(tx: Tx, businessId: string, venue: string, from: string, to: string, existing: GridShift[], includePast = false): Promise<GridShift[]> {
  const demand: GridShift[] = [];
  for (const slot of await staffingSlots(tx, businessId, venue, from, to, includePast)) {
    const count = existing.filter(s => s.roleId === slot.roleId && s.startsAt === slot.startsAt && s.endsAt === slot.endsAt).length;
    for (let index = count; index < slot.headcount; index++) demand.push({
      ...slot, id: `staffing:${slot.date}:${slot.roleId}:${slot.startTime}:${index}`,
      staffingDemand: true, endsNextDay: false, employeeId: null, employeeName: null,
      isOpen: true, isManualOverride: false, reasons: [],
    });
  }
  return demand;
}

/** Caller holds the draft-period lock. Add missing cover for the edited day; never rebuild or delete shared work. */
export async function materializeCalendarDemand(tx: Tx, businessId: string, periodId: string, venue: string, date: string) {
  const created: string[] = [];
  for (const slot of await staffingSlots(tx, businessId, venue, date, date)) {
    const range = `[${new Date(slot.startsAt).toISOString()},${new Date(slot.endsAt).toISOString()})`;
    const { rows } = await tx.execute(sql`select count(*)::int as count from scheduling.shift
      where business_id=${businessId} and period_id=${periodId} and role_id=${slot.roleId} and time_range=${range}::tstzrange`);
    const missing = Math.max(0, slot.headcount - Number(rows[0].count));
    if (missing) { const inserted = await tx.insert(shift).values(Array.from({ length: missing }, () => ({
      businessId, periodId, locationId: venue, roleId: slot.roleId, timeRange: range, isManualOverride: false,
      breakMinutes: ruleBreak(businessId, sql`${range}::tstzrange`),
    }))).returning({ id: shift.id }); created.push(...inserted.map(row => row.id)); }
  }
  return created;
}
