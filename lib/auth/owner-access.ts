import { tenantStaffAccess, type OwnerAccessError, type OwnerRequest } from './tenant-access';

export type { OwnerAccessError, OwnerRequest };

/**
 * Owner authority for one tenant host — `tenantStaffAccess` with the location
 * managers removed again. It gates what §3.6 keeps to the owner: business
 * settings, roles, locations, certifications, employee records and GDPR. Every
 * operation a location manager may run takes `tenantStaffAccess` instead and
 * scopes itself on `location_id`.
 */
export async function ownerAccess(
  request: OwnerRequest,
): Promise<{ businessId: string; userId: string } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (access.role !== 'owner') return { error: 'forbidden' };
  return { businessId: access.businessId, userId: access.userId };
}
