import { NextResponse, type NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { ownerAccess } from '@/modules/scheduling/server/access';
import { disconnectCalendar } from '@/modules/scheduling/server/calendar/connection';
import { apiError } from '@/lib/http/owner';
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    await disconnectCalendar(access.businessId);
    return new NextResponse(null, { status: 303, headers: { Location: '/owner/setup?section=calendar&calendar=disconnected', 'Cache-Control': 'no-store' } });
  } catch { return authJson({ error: 'service_unavailable' }, 503); }
}
