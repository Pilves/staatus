import { and, eq } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { employee } from '../../db/schema';
import { employeeAccess, type EmployeeAccessError } from '../auth/employee-access';
import type { OwnerRequest } from '../auth/owner-access';
import { ageAt } from './age';
import { myProfileInput } from './input';

export type MyProfile = { id: string; firstName: string; lastName: string; phone: string | null; dateOfBirth: string | null };

const columns = { id: employee.id, firstName: employee.firstName, lastName: employee.lastName, phone: employee.phone, dateOfBirth: employee.dateOfBirth };

/** The signed-in employee's own details for the Me page; null when the row is gone. */
export async function readMyProfile(businessId: string, employeeId: string): Promise<MyProfile | null> {
  const [row] = await withTenantContext(businessId, (tx) =>
    tx.select(columns).from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)))
      .limit(1),
  );
  return row ?? null;
}

/**
 * The employee edits their own name, phone and date of birth. Everything
 * else on the row — hours, roles, locations, the minor flags — stays the
 * owner's, except that a known date of birth decides `isMinor` exactly as the
 * owner's write does (`employees.ts` `fields`), so the rules never disagree.
 */
export async function updateMyProfile(
  request: OwnerRequest, body: unknown,
): Promise<{ profile: MyProfile } | { error: EmployeeAccessError | 'invalid_request' }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = myProfileInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const data = parsed.data;
  const age = ageAt(data.dateOfBirth, new Date());
  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.update(employee)
      .set({ ...data, ...(age === null ? {} : { isMinor: age < 18, ...(age < 18 ? {} : { compulsoryEducation: false }) }) })
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .returning(columns);
    return row ? { profile: row } : { error: 'not_found' };
  });
}
