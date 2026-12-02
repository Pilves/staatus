import { NextResponse, type NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { ownerAccess } from '@/modules/scheduling/server/access';
import { PROVISION_QUEUE } from '@/modules/scheduling/server/calendar/connection';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { apiError } from '@/lib/http/owner';
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    await withTenantContext(access.businessId, async (tx) => {
      const failed = await tx.execute(sql`select location_id from scheduling.google_calendar_location where business_id=${access.businessId} and status='failed'`);
      for (const r of failed.rows) await enqueueJob(tx, PROVISION_QUEUE, { businessId: access.businessId, locationId: String(r.location_id) });
    });
    return new NextResponse(null, { status: 303, headers: { Location: '/owner/setup?section=calendar', 'Cache-Control': 'no-store' } });
  } catch { return authJson({ error: 'service_unavailable' }, 503); }
}
