import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { employee, schedulingPreference } from '../../../db/schema/index';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import type { SchedulingPreference } from '../rules/preference';

/**
 * The employee's own scheduling preference, read and written from the portal
 * (§3.8). Authority is `employeeAccess`: the host is reparsed, the session
 * revalidated and the `employee.user_id` link resolved on every call, so an
 * employee can only ever read or set their own row.
 *
 * The scoring the generator does with the value lives in
 * `./rules/preference.ts`, which stays free of any database import so the pure
 * core can keep importing it.
 */

export type PreferenceError = EmployeeAccessError | 'invalid_request';

const preferenceSchema = z.object({
  preference: z.enum(schedulingPreference.enumValues),
}).strict();

export async function readMyPreference(
  request: OwnerRequest,
): Promise<{ preference: SchedulingPreference } | { error: PreferenceError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  const [row] = await withTenantContext(access.businessId, (tx) =>
    tx
      .select({ preference: employee.schedulingPreference })
      .from(employee)
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .limit(1),
  );
  return row ? { preference: row.preference } : { error: 'not_found' };
}

export async function saveMyPreference(
  request: OwnerRequest,
  body: unknown,
): Promise<{ preference: SchedulingPreference } | { error: PreferenceError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = preferenceSchema.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };

  // The employee id comes from the session-resolved access, never from the
  // body, and `business_id` is repeated in the predicate so RLS is not the
  // only thing keeping the write inside the tenant.
  const [row] = await withTenantContext(access.businessId, (tx) =>
    tx
      .update(employee)
      .set({ schedulingPreference: parsed.data.preference })
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .returning({ preference: employee.schedulingPreference }),
  );
  return row ? { preference: row.preference } : { error: 'not_found' };
}
