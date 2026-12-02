import { and, asc, eq, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { location, role, staffingTarget } from '../../../db/schema/index';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import type { Tx } from '../../../db/tx';
import { lockStaffingLocation } from './staffing-day-lock';

const uuidValue = z.string().regex(uuidPattern);
export const timeValue = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
export const short = (value: string) => value.slice(0, 5);

export const staffingTargetInput = z.object({
  id: z.union([uuidValue, z.null()]),
  roleId: uuidValue,
  weekday: z.number().int().min(1).max(7),
  startTime: timeValue,
  endTime: timeValue,
  headcount: z.number().int().min(1).max(999),
  // Both null = the standing target; both set = a seasonal override window.
  effectiveFrom: z.union([isoDateValue, z.null()]),
  effectiveTo: z.union([isoDateValue, z.null()]),
}).strict()
  .refine(({ startTime, endTime }) => minutes(endTime) > minutes(startTime))
  .refine(({ effectiveFrom, effectiveTo }) => (effectiveFrom === null) === (effectiveTo === null)
    && (effectiveFrom === null || effectiveTo === null || effectiveFrom <= effectiveTo));


export type StaffingTarget = {
  id: string; roleId: string; weekday: number; startTime: string; endTime: string;
  headcount: number; effectiveFrom: string | null; effectiveTo: string | null;
};
export type StaffingView = { id: string; name: string; targets: StaffingTarget[] };
type StaffingError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'unknown_role' | 'overlapping_window';

const columns = {
  id: staffingTarget.id, roleId: staffingTarget.roleId, weekday: staffingTarget.weekday,
  startTime: staffingTarget.startTime, endTime: staffingTarget.endTime, headcount: staffingTarget.headcount,
  effectiveFrom: staffingTarget.effectiveFrom, effectiveTo: staffingTarget.effectiveTo,
};

// The location and the role must belong to this tenant, checked inside the
// write transaction so another business's ids cannot be attached to a target.
async function ownsLocation(tx: Tx, businessId: string, locationId: string) {
  const [found] = await tx.select({ name: location.name }).from(location)
    .where(and(eq(location.id, locationId), eq(location.businessId, businessId)));
  return found?.name ?? null;
}

async function read(tx: Tx, businessId: string, locationId: string, name: string): Promise<StaffingView> {
  const targets = await tx.select(columns).from(staffingTarget)
    .where(and(eq(staffingTarget.locationId, locationId), eq(staffingTarget.businessId, businessId)))
    .orderBy(asc(staffingTarget.weekday), asc(staffingTarget.startTime), asc(staffingTarget.id));
  return { id: locationId, name, targets: targets.map((row) => ({ ...row, startTime: short(row.startTime), endTime: short(row.endTime) })) };
}

export async function listStaffingTargets(
  request: OwnerRequest, locationId: string,
): Promise<{ staffing: StaffingView } | { error: StaffingError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    const name = await ownsLocation(tx, access.businessId, locationId);
    if (name === null) return { error: 'not_found' as const };
    return { staffing: await read(tx, access.businessId, locationId, name) };
  });
}

export async function saveStaffingTarget(
  request: OwnerRequest, locationId: string, input: unknown,
): Promise<{ staffing: StaffingView } | { error: StaffingError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };
  const parsed = staffingTargetInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { id, ...data } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    if (!await lockStaffingLocation(tx, access.businessId, locationId)) return { error: 'not_found' as const };
    const name = await ownsLocation(tx, access.businessId, locationId);
    if (name === null) return { error: 'not_found' as const };
    const [owned] = await tx.select({ id: role.id }).from(role)
      .where(and(eq(role.id, data.roleId), eq(role.businessId, access.businessId)));
    if (!owned) return { error: 'unknown_role' as const };

    // Two targets for the same location, role and weekday may not cover the
    // same moment on the same dates — the generator would read doubled demand.
    const clash = await tx.select({ id: staffingTarget.id }).from(staffingTarget).where(and(
      eq(staffingTarget.businessId, access.businessId),
      eq(staffingTarget.locationId, locationId),
      eq(staffingTarget.roleId, data.roleId),
      eq(staffingTarget.weekday, data.weekday),
      sql`${staffingTarget.startTime} < ${data.endTime}::time and ${staffingTarget.endTime} > ${data.startTime}::time`,
      data.effectiveFrom === null
        ? sql`true`
        : or(sql`${staffingTarget.effectiveFrom} is null`,
          sql`${staffingTarget.effectiveFrom} <= ${data.effectiveTo}::date and ${staffingTarget.effectiveTo} >= ${data.effectiveFrom}::date`),
      id ? ne(staffingTarget.id, id) : undefined,
    ));
    if (clash.length) return { error: 'overlapping_window' as const };

    // A future dated window is part of effective demand too. A weekly window
    // may coexist only if it is explicitly zeroed on that date, or is the
    // exact window that the day's override replaces.
    const overlap = await tx.execute(sql`select 1 from scheduling.staffing_day_override o
      join public.business b on b.id=o.business_id
      where o.business_id=${access.businessId} and o.location_id=${locationId} and o.role_id=${data.roleId}
        and o.date >= (now() at time zone b.time_zone)::date
        and extract(isodow from o.date)::int=${data.weekday}
        and (${data.effectiveFrom}::date is null or o.date >= ${data.effectiveFrom}::date)
        and (${data.effectiveTo}::date is null or o.date <= ${data.effectiveTo}::date)
        and o.headcount > 0 and o.start_time < ${data.endTime}::time and o.end_time > ${data.startTime}::time
        and not (o.start_time=${data.startTime}::time and o.end_time=${data.endTime}::time)
        and not exists (select 1 from scheduling.staffing_day_override zeroed
          where zeroed.business_id=o.business_id and zeroed.location_id=o.location_id and zeroed.role_id=o.role_id
            and zeroed.date=o.date and zeroed.start_time=${data.startTime}::time and zeroed.end_time=${data.endTime}::time
            and zeroed.headcount=0)
      limit 1`);
    if (overlap.rows.length) return { error: 'overlapping_window' as const };

    if (id) {
      const [updated] = await tx.update(staffingTarget).set(data)
        .where(and(eq(staffingTarget.id, id), eq(staffingTarget.locationId, locationId),
          eq(staffingTarget.businessId, access.businessId)))
        .returning({ id: staffingTarget.id });
      if (!updated) return { error: 'not_found' as const };
    } else {
      await tx.insert(staffingTarget).values({ businessId: access.businessId, locationId, ...data });
    }
    return { staffing: await read(tx, access.businessId, locationId, name) };
  });
}

export async function removeStaffingTarget(
  request: OwnerRequest, locationId: string, targetId: string,
): Promise<{ staffing: StaffingView } | { error: StaffingError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId) || !uuidPattern.test(targetId)) return { error: 'invalid_id' };
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    if (!await lockStaffingLocation(tx, access.businessId, locationId)) return { error: 'not_found' as const };
    const name = await ownsLocation(tx, access.businessId, locationId);
    if (name === null) return { error: 'not_found' as const };
    const [removed] = await tx.delete(staffingTarget)
      .where(and(eq(staffingTarget.id, targetId), eq(staffingTarget.locationId, locationId),
        eq(staffingTarget.businessId, access.businessId)))
      .returning({ id: staffingTarget.id });
    if (!removed) return { error: 'not_found' as const };
    return { staffing: await read(tx, access.businessId, locationId, name) };
  });
}
