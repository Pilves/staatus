import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { business, employee } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import { AVERAGE_MONTH_WEEKS, hoursBasisOf, type HoursBasis } from '@/lib/people/hours-basis';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';

/**
 * The employee's own weekly hours wish (§3.8, ADR 0019), read and written from
 * the portal. Authority is `employeeAccess`, so the row is always the
 * session's own and the body carries the number and nothing else.
 *
 * The owner's `min_weekly_hours` / `max_weekly_hours` bound the wish at write
 * time and are returned with it, so the form can show the allowed range. The
 * generator clamps again at run time, because the owner may move a limit after
 * the wish was saved; the limit always wins.
 */

/** `basis` is the business's (ADR 0045): every figure is a week's or a month's. */
export type HoursWish = { desired: number | null; min: number | null; max: number | null; basis: HoursBasis };
export type HoursWishError = EmployeeAccessError | 'invalid_request' | 'out_of_range';

// A week's or a month's hours (the column's CHECK); zero is not a wish — a
// week off is a leave request.
const WISH_CEILING = { week: 168, month: 744 } as const;
const wishSchema = z.object({
  hours: z.union([z.number().int().min(1).max(WISH_CEILING.month), z.null()]),
  inputBasis: z.literal('month').optional(),
}).strict();

const basisOf = async (tx: Tx, businessId: string) => {
  // `business` is the tenant root (no RLS); the id is the session's own.
  const [row] = await tx.select({ hoursBasis: business.hoursBasis }).from(business).where(eq(business.id, businessId));
  return hoursBasisOf(row?.hoursBasis);
};

const columns = {
  desired: employee.desiredWeeklyHours,
  min: employee.minWeeklyHours,
  max: employee.maxWeeklyHours,
};

export async function readMyHoursWish(
  request: OwnerRequest,
): Promise<{ wish: HoursWish } | { error: HoursWishError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.select(columns).from(employee)
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .limit(1);
    return row ? { wish: { ...row, basis: await basisOf(tx, access.businessId) } } : { error: 'not_found' as const };
  });
}

export async function saveMyHoursWish(
  request: OwnerRequest,
  body: unknown,
): Promise<{ wish: HoursWish } | { error: HoursWishError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = wishSchema.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const requested = parsed.data.hours;

  return withTenantContext(access.businessId, async (tx) => {
    // Lock the business first, as the owner basis switch does, so the input
    // cannot be interpreted under a different basis midway through the write.
    const [tenant] = await tx.select({ hoursBasis: business.hoursBasis }).from(business).where(eq(business.id, access.businessId)).for('share');
    if (!tenant) return { error: 'not_found' as const };
    const basis = hoursBasisOf(tenant.hoursBasis);
    const hours = requested !== null && parsed.data.inputBasis === 'month' && basis === 'week'
      ? Math.round(requested / AVERAGE_MONTH_WEEKS) : requested;
    const mine = and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId));
    const [limits] = await tx.select(columns).from(employee).where(mine).limit(1).for('update');
    if (!limits) return { error: 'not_found' as const };
    if (hours !== null && (hours < 1 || hours > WISH_CEILING[basis] || (limits.min !== null && hours < limits.min) || (limits.max !== null && hours > limits.max))) {
      return { error: 'out_of_range' as const };
    }
    const [row] = await tx.update(employee).set({ desiredWeeklyHours: hours }).where(mine).returning(columns);
    return { wish: { ...row, basis } };
  });
}
