import { requireModuleAccess } from '@/lib/modules/access';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../db/tx';

// The only door the Time-and-Attendance module (schema `attendance`) has into
// scheduling data. It lives here because scheduling owns and publishes this
// interface; T&A never queries `scheduling.*` itself (AGENTS.md, "Module
// isolation").

/** Facts only — no derived status, no formatting. The caller derives. */
export type ScheduledShift = {
  shiftId: string;
  employeeId: string;
  locationId: string;
  locationName: string;
  roleName: string;
  /** ISO 8601 instants, as `MyShift` reports them; the caller formats them. */
  startsAt: string;
  endsAt: string;
};

/** T&A needs "today" in the tenant's zone, and must not read `public.business` itself. */
export { tenantTimeZone } from './swaps';
export { listPeriods } from './periods';
/** Whether phone clocks run at a location on a date, from the windows payroll prices (ADR 0051). */
export { phoneClockOpenAt } from './payroll/source-read';

/**
 * The assigned shifts of the current published version of a period, overlapping
 * the window `[from, to)`.
 *
 * The predicate is `liveShift` (`swaps.ts`) **without** its
 * `upper(s.time_range) > now` clause: attendance reads the past, and a shift
 * that has already finished is exactly what a variance report compares actuals
 * against. Reusing `liveShift` here would empty every report.
 *
 * The window matches by **overlap**, not containment: a shift that starts
 * before `from` or ends after `to` is still worked partly inside it, which is
 * what the day and period reports need. The caller decides how to count the
 * part outside.
 *
 * `locationIds` omitted means every location the tenant context can see;
 * `locationIds: []` means no location and returns nothing. An empty scope is an
 * empty result, never "all" — the same rule the manager dashboard applies.
 *
 * A shift with no `scheduling.shift_assignment` row has no employee, so it is
 * not a row this function returns.
 *
 * Runs on the caller's `Tx` and opens no transaction of its own: the tenant
 * context, and with it RLS, is the caller's `withTenantContext`. The explicit
 * `business_id` predicates are belt and braces on top of the policies.
 */
export async function listPublishedShifts(
  tx: Tx,
  businessId: string,
  q: { from: Date; to: Date; employeeId?: string; locationIds?: string[] },
): Promise<ScheduledShift[]> {
  if (q.locationIds?.length === 0 || requireModuleAccess('scheduling')) return [];

  const byEmployee = q.employeeId === undefined
    ? sql.empty()
    : sql`and a.employee_id = ${q.employeeId}`;
  // `sql.param` and not a bare array: the template would otherwise spread the
  // list into one placeholder per id, which stops being an array the moment
  // there is exactly one location.
  const byLocation = q.locationIds === undefined
    ? sql.empty()
    : sql`and s.location_id = any(${sql.param(q.locationIds)}::uuid[])`;

  // Instants are selected as epochs for the same reason as `employee-read.ts`:
  // Drizzle hands back Postgres' text form, which `new Date` does not parse
  // portably.
  const { rows } = await tx.execute(sql`
    select
      s.id,
      a.employee_id,
      s.location_id,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at,
      l.name as location_name,
      r.name as role_name
    from scheduling.shift_assignment a
    join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    join public.location l on l.id = s.location_id and l.business_id = s.business_id
    join public.role r on r.id = s.role_id and r.business_id = s.business_id
    where a.business_id = ${businessId}
      and s.time_range && tstzrange(
        ${q.from.toISOString()}::timestamptz, ${q.to.toISOString()}::timestamptz, '[)'
      )
      and p.status = 'published'
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id
          and n.business_id = p.business_id
          and n.status = 'published'
      )
      ${byEmployee}
      ${byLocation}
    order by lower(s.time_range), s.id
  `);

  return rows.map((row): ScheduledShift => ({
    shiftId: String(row.id),
    employeeId: String(row.employee_id),
    locationId: String(row.location_id),
    locationName: String(row.location_name),
    roleName: String(row.role_name),
    startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
    endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
  }));
}

/**
 * Whether `[from, to)` at `locationId` touches a payroll period the owner has
 * closed (payroll.md §3c.4b, ADR 0041): attendance refuses to add, correct or
 * void time inside one until it is reopened. A period's dates are read on the
 * tenant's clock, as payroll reads them. Whatever the scheduling access: a
 * closed period stays closed while a subscription lapses.
 *
 * The location row is held `for share` until the caller commits, so a close
 * of that location (`for no key update`) waits for this correction, and a
 * correction that starts after the close sees it.
 */
export async function inClosedPayrollPeriod(
  tx: Tx,
  businessId: string,
  q: { locationId: string; from: Date; to: Date },
): Promise<boolean> {
  await tx.execute(sql`
    select 1 from public.location where id = ${q.locationId} and business_id = ${businessId} for share
  `);
  const { rows } = await tx.execute(sql`
    select 1
    from scheduling.payroll_period r
    join public.business b on b.id = r.business_id
    where r.business_id = ${businessId}
      and r.location_id = ${q.locationId}
      and r.closed_at is not null
      and (r.period_from::timestamp at time zone b.time_zone) < ${q.to.toISOString()}::timestamptz
      and ((r.period_to + 1)::timestamp at time zone b.time_zone) > ${q.from.toISOString()}::timestamptz
    limit 1
  `);
  return rows.length > 0;
}
