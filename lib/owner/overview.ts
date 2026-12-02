import { eq } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { business } from '@/db/schema';
import { tenantStaffAccess, type OwnerRequest } from '@/lib/auth/tenant-access';
import { ownerAccess } from '@/lib/auth/owner-access';

/** A business-wide presentation preference; each Overview read keeps its own access checks. */
export async function readOverviewSettings(request: OwnerRequest) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const [row] = await withTenantContext(access.businessId, tx => tx.select({ overviewEnabled: business.overviewEnabled })
    .from(business).where(eq(business.id, access.businessId)));
  return row ?? { error: 'not_found' as const };
}

export async function setOwnerOverview(request: OwnerRequest, input: unknown) {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const enabled = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).overviewEnabled : undefined;
  if (typeof enabled !== 'boolean') return { error: 'invalid_request' as const };
  return withTenantContext(access.businessId, async tx => {
    const [row] = await tx.update(business).set({ overviewEnabled: enabled, updatedAt: new Date() })
      .where(eq(business.id, access.businessId)).returning({ overviewEnabled: business.overviewEnabled });
    return row ?? { error: 'not_found' as const };
  });
}
