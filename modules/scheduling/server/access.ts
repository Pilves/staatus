/** Scheduling uses shared tenant identity, membership and role authorization. */
import { tenantStaffAccess as staffIdentity, type OwnerAccessError as IdentityError, type OwnerRequest } from '@/lib/auth/tenant-access';
import { ownerAccess as ownerIdentity } from '@/lib/auth/owner-access';
import { employeeAccess as employeeIdentity } from '@/lib/auth/employee-access';
import { requireModuleAccess } from '@/lib/modules/access';

export type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
export { employeeScope, inLocationScope, locationScope, locationScopeSql, ownsEmployee, readableEmployee, readableRetainedEmployee } from '@/lib/auth/tenant-access';
export type OwnerAccessError = IdentityError | 'module_disabled' | 'subscription_required';
export type { EmployeeIdentity } from '@/lib/auth/employee-access';
export type EmployeeAccessError = OwnerAccessError;

// Shared identity access already caches reads within one render (ADR 0067).
function schedulingAccess<T extends { businessId: string }>(identity: T | { error: IdentityError }): T | { error: OwnerAccessError } {
  if ('error' in identity) return identity;
  return requireModuleAccess('scheduling') ?? identity;
}

export async function tenantStaffAccess(request: OwnerRequest) {
  return schedulingAccess(await staffIdentity(request));
}

export async function ownerAccess(request: OwnerRequest) {
  return schedulingAccess(await ownerIdentity(request));
}

export async function employeeAccess(request: OwnerRequest) {
  return schedulingAccess(await employeeIdentity(request));
}
