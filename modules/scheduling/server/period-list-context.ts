import { eq } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { business } from '@/db/schema';
import { tenantStaffAccess, type OwnerRequest } from './access';
export async function periodListToday(request: OwnerRequest): Promise<string | null> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return null;
  const [row] = await withTenantContext(access.businessId, tx => tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId)));
  return row ? new Intl.DateTimeFormat('en-CA', { timeZone: row.timeZone }).format(new Date()) : null;
}
