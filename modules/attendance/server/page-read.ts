import { withTenantContext } from '../../../db/client';
import { tenantStaffAccess, type OwnerRequest } from '../../../lib/auth/tenant-access';
import { tenantTimeZone } from '../../scheduling/server/attendance-read';

/**
 * The tenant's zone, or null when the caller has no scheduling authority here.
 * A null answer only picks the default date: the report operation resolves
 * access again and is what actually refuses the read.
 */
export async function attendanceTimeZone(request: OwnerRequest): Promise<string | null> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return null;
  return withTenantContext(access.businessId, (tx) => tenantTimeZone(tx, access.businessId));
}
