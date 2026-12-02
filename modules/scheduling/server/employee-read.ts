import { eq, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { business } from '../../../db/schema/index';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';

/**
 * Against the previous published version of the same period, matched by slot —
 * location, role and exact time — because shift ids do not survive a version
 * (§3.1 "Next version"). `changed` is a shift this employee did not hold in
 * that slot before: its time, role, location, planned break (ADR 0059) or
 * assignee differs. `cancelled`
 * is a shift they held in the version the live one replaced and no longer
 * hold. Anything else is `confirmed`, however many versions the period has had.
 */
export type MyShiftStatus = 'confirmed' | 'changed' | 'cancelled';

export type MyShift = {
  id: string;
  /** ISO 8601 instant; the caller formats it in `timeZone`. */
  startsAt: string;
  endsAt: string;
  locationName: string;
  roleName: string;
  status: MyShiftStatus;
  /** Planned unpaid break in minutes, when there is one (ADR 0059). */
  breakMinutes?: number;
  /** The manager's note on this shift; only its holder reads it. Null on a cancelled row. */
  note: string | null;
};

/**
 * The employee's own upcoming shifts, earliest first (§3.8 "Schedule view").
 *
 * Published periods only — a draft is the owner's working copy and must never
 * reach an employee. A published period that a later published version
 * supersedes is excluded too, so a replaced schedule is not shown alongside
 * the one that replaced it.
 */
export async function listMyShifts(
  request: OwnerRequest,
): Promise<{ shifts: MyShift[]; timeZone: string } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const [tenant] = await tx
      .select({ timeZone: business.timeZone })
      .from(business)
      .where(eq(business.id, access.businessId))
      .limit(1);

    // Instants are selected as epochs for the same reason as the generator's
    // loader: Drizzle hands back Postgres' text form, which `new Date` does
    // not parse portably.
    //
    // Two sets unioned: the active set (shifts in the current published period
    // for each date range / location) and the cancelled set (shifts this
    // employee had in a now-superseded period that the successor did not keep).
    // `status_ord` is a sort tiebreaker so confirmed/changed sort before
    // cancelled when two shifts share the same start instant.
    const { rows } = await tx.execute(sql`
      -- Active: the employee's shifts in the live published period.
      select
        s.id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        l.name as location_name,
        r.name as role_name,
        s.break_minutes,
        p.previous_version_id is not null and not exists (
          select 1
          from scheduling.shift s2
          join scheduling.shift_assignment a2
            on a2.shift_id = s2.id and a2.business_id = s2.business_id
          where s2.period_id = p.previous_version_id
            and s2.business_id = ${access.businessId}
            and s2.location_id = s.location_id
            and s2.role_id = s.role_id
            and s2.time_range = s.time_range
            and s2.break_minutes = s.break_minutes
            and a2.employee_id = ${access.employeeId}
        ) as changed,
        false as cancelled,
        s.note,
        0 as status_ord
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      where a.business_id = ${access.businessId}
        and a.employee_id = ${access.employeeId}
        and p.status = 'published'
        and upper(s.time_range) > now()
        and not exists (
          select 1 from scheduling.schedule_period n
          where n.previous_version_id = p.id
            and n.business_id = p.business_id
            and n.status = 'published'
        )

      union all

      -- Cancelled: shifts from a superseded period where the successor period
      -- has no shift at the same (location, role, time_range) assigned to this
      -- employee. The successor is the published period that lists the superseded
      -- one as its previous_version. Publish marks the replaced row
      -- superseded, so that is the status read; published is kept for a
      -- row written before that status existed.
      select
        s.id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        l.name as location_name,
        r.name as role_name,
        s.break_minutes,
        false as changed,
        true as cancelled,
        null as note,
        1 as status_ord
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join scheduling.schedule_period n
        on n.previous_version_id = p.id
        and n.business_id = p.business_id
        and n.status = 'published'
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      where a.business_id = ${access.businessId}
        and a.employee_id = ${access.employeeId}
        and p.status in ('published', 'superseded')
        and upper(s.time_range) > now()
        and not exists (
          select 1
          from scheduling.shift s2
          join scheduling.shift_assignment a2
            on a2.shift_id = s2.id and a2.business_id = s2.business_id
          where s2.period_id = n.id
            and s2.business_id = ${access.businessId}
            and s2.location_id = s.location_id
            and s2.role_id = s.role_id
            and s2.time_range = s.time_range
            and a2.employee_id = ${access.employeeId}
        )

      order by starts_at, status_ord, id
    `);

    return {
      timeZone: tenant.timeZone,
      shifts: rows.map((row): MyShift => ({
        id: String(row.id),
        startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
        endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
        locationName: String(row.location_name),
        roleName: String(row.role_name),
        status: row.cancelled ? 'cancelled' : row.changed ? 'changed' : 'confirmed',
        ...(Number(row.break_minutes) > 0 && { breakMinutes: Number(row.break_minutes) }),
        note: row.note == null ? null : String(row.note),
      })),
    };
  });
}
