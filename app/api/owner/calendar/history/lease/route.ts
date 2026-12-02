import type { NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { errorStatus } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { tenantStaffAccess } from '@/modules/scheduling/server/access';

/** Keep this user's page history alive while they are using Schedule. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access) return authJson(access, errorStatus(access.error));
    await withTenantContext(access.businessId, tx => tx.execute(sql`update scheduling.calendar_history set last_seen_at=now() where business_id=${access.businessId} and user_id=${access.userId} and last_seen_at >= now() - interval '8 days'`));
    return authJson({ ok: true });
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
