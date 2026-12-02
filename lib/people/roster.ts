import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { employee, employeeLocation, employeeRole } from '../../db/schema/index';
import { employeeScope, locationScope, tenantStaffAccess, type OwnerAccessError, type OwnerRequest } from '../auth/tenant-access';
import { leftAt } from './left';

export type RosterEmployee = {
  id: string; name: string; locationIds: string[]; roleIds: string[]; mainRoleId?: string | null;
  /**
   * Someone who has left stays on the roster, so the shifts they worked keep
   * their name, and is offered for nothing from this local day, or this
   * instant, on (ADR 0061). Null for everyone else.
   */
  leftOn: string | null; leftAt: number | null;
};

/** Scheduling choices only; personal details and employee administration stay owner-only. */
export async function listSchedulingRoster(
  request: OwnerRequest,
): Promise<{ employees: RosterEmployee[] } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    // Erased staff (§2.5) are no longer schedulable; they drop out of the
    // assignment picker like they already drop out of `employee_location`.
    const people = await tx.select({
      id: employee.id, firstName: employee.firstName, lastName: employee.lastName, leftOn: employee.leftOn,
      leftAt: sql<number | null>`extract(epoch from ${leftAt('employee')}) * 1000`.mapWith((v) => (v === null ? null : Number(v))),
    })
      .from(employee)
      .where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt), employeeScope(access, employee.id)))
      .orderBy(asc(employee.lastName), asc(employee.firstName), asc(employee.id));
    const locations = await tx.select({ employeeId: employeeLocation.employeeId, id: employeeLocation.locationId })
      .from(employeeLocation)
      .where(and(eq(employeeLocation.businessId, access.businessId), locationScope(access, employeeLocation.locationId)));
    const roles = await tx.select({ employeeId: employeeRole.employeeId, id: employeeRole.roleId, isMain: employeeRole.isMain })
      .from(employeeRole)
      .where(and(eq(employeeRole.businessId, access.businessId), employeeScope(access, employeeRole.employeeId)));
    return {
      employees: people.map((person) => ({
        id: person.id,
        name: `${person.firstName} ${person.lastName}`,
        locationIds: locations.filter((link) => link.employeeId === person.id).map((link) => link.id),
        roleIds: roles.filter((link) => link.employeeId === person.id).map((link) => link.id),
        ...(roles.find((link) => link.employeeId === person.id && link.isMain)?.id && { mainRoleId: roles.find((link) => link.employeeId === person.id && link.isMain)!.id }),
        leftOn: person.leftOn,
        leftAt: person.leftAt,
      })),
    };
  });
}

/**
 * Names for the pending queue. `listEmployees` is owner-only, so a location
 * manager's leave queue rendered ids; this is the same roster narrowed by
 * `employeeScope`, which is also what scopes `listLeaveRequests`.
 */
export async function listScopedEmployeeNames(
  request: OwnerRequest,
): Promise<{ employees: { id: string; name: string }[] } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const rows = await withTenantContext(access.businessId, (tx) => tx
    .select({ id: employee.id, firstName: employee.firstName, lastName: employee.lastName })
    .from(employee)
    .where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt), employeeScope(access, employee.id)))
    .orderBy(asc(employee.lastName), asc(employee.firstName)));
  return { employees: rows.map((row) => ({ id: row.id, name: `${row.firstName} ${row.lastName}` })) };
}
