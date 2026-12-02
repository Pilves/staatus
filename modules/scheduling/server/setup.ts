import { and, count, desc, eq, exists, isNull } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import {
  employee, employeeLocation, employeeRole, location, role, schedulePeriod, staffingTarget,
} from '../../../db/schema/index';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '@/modules/scheduling/server/access';

/**
 * What the owner has configured so far, for the guided setup at `/owner`.
 *
 * Read-only, and derived on every render: nothing here is a stored "onboarding
 * complete" flag. Deleting the last role re-locks every step after it, because
 * the answer is recomputed from the rows that exist rather than remembered.
 *
 * One transaction, six counted reads. The page renders five gates from it, so
 * five separate list reads would be five round trips to answer a question none
 * of them is shaped for.
 */

export type SetupPeriod = {
  id: string;
  startDate: string;
  endDate: string;
  status: 'idle' | 'generating' | 'draft' | 'published' | 'superseded';
  locationName: string;
};

export type OwnerSetup = {
  locations: number;
  roles: number;
  /** Every employee not erased, whether or not the generator can ever use them. */
  employees: number;
  /**
   * Employees not erased holding at least one location AND at least one role:
   * the generator's candidates are the tenant's employees with `erased_at` null
   * (`generator/load.ts`), and a shift's pool is that location and role
   * intersection (`modules/scheduling/rules/eligibility.ts`), so an employee
   * missing either is invisible to the generator — counting them as set up
   * would promise a draft that comes out entirely unfilled.
   */
  schedulableEmployees: number;
  staffingTargets: number;
  periods: number;
  /** Where the staffing step sends the owner; null until a location exists. */
  firstLocationId: string | null;
  /** The newest period, for the home state's next action. */
  latestPeriod: SetupPeriod | null;
};

export type SetupError = OwnerAccessError;

export async function getOwnerSetup(
  request: OwnerRequest,
): Promise<{ setup: OwnerSetup } | { error: SetupError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const businessId = access.businessId;

  return withTenantContext(businessId, async (tx) => {
    const holds = (table: typeof employeeLocation | typeof employeeRole) =>
      exists(
        tx
          .select({ ok: table.employeeId })
          .from(table)
          .where(and(eq(table.employeeId, employee.id), eq(table.businessId, businessId))),
      );

    // Sequential on purpose: these all run on the one connection the
    // transaction holds, and `pg` does not support concurrent queries on a
    // single client.
    const locations = await tx.select({ n: count() }).from(location).where(eq(location.businessId, businessId));
    const roles = await tx.select({ n: count() }).from(role).where(eq(role.businessId, businessId));
    // An erased person (§2.5) stays on file for history but is nobody to schedule.
    const current = and(eq(employee.businessId, businessId), isNull(employee.erasedAt));
    const employees = await tx.select({ n: count() }).from(employee).where(current);
    const schedulable = await tx
      .select({ n: count() })
      .from(employee)
      .where(and(current, holds(employeeLocation), holds(employeeRole)));
    const targets = await tx.select({ n: count() }).from(staffingTarget).where(eq(staffingTarget.businessId, businessId));
    const periods = await tx.select({ n: count() }).from(schedulePeriod).where(eq(schedulePeriod.businessId, businessId));
    const [latest] = await tx
      .select({
        id: schedulePeriod.id,
        startDate: schedulePeriod.startDate,
        endDate: schedulePeriod.endDate,
        status: schedulePeriod.status,
        locationName: location.name,
      })
      .from(schedulePeriod)
      .innerJoin(
        location,
        and(eq(location.id, schedulePeriod.locationId), eq(location.businessId, schedulePeriod.businessId)),
      )
      .where(eq(schedulePeriod.businessId, businessId))
      .orderBy(desc(schedulePeriod.createdAt), desc(schedulePeriod.id))
      .limit(1);

    const [first] = await tx
      .select({ id: location.id })
      .from(location)
      .where(eq(location.businessId, businessId))
      .orderBy(location.name, location.id)
      .limit(1);

    return {
      setup: {
        locations: locations[0]?.n ?? 0,
        roles: roles[0]?.n ?? 0,
        employees: employees[0]?.n ?? 0,
        schedulableEmployees: schedulable[0]?.n ?? 0,
        staffingTargets: targets[0]?.n ?? 0,
        periods: periods[0]?.n ?? 0,
        firstLocationId: first?.id ?? null,
        latestPeriod: latest ?? null,
      },
    };
  });
}
