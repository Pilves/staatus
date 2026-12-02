import { NextResponse, type NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { retryLocationCalendarSync } from '@/modules/scheduling/server/calendar/retry';
import { apiError } from '@/lib/http/owner';

/** "Retry sync" on a Settings → Calendar location row: a form post that returns to the section. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const locationId = (await request.formData().catch(() => null))?.get('locationId');
    const result = await retryLocationCalendarSync(request, typeof locationId === 'string' ? locationId : '');
    if ('error' in result) return result.error === 'calendar_not_configured' ? authJson({ error: result.error }, 503) : apiError(result.error);
    return new NextResponse(null, { status: 303, headers: { Location: '/owner/setup?section=calendar&calendar=syncRetried', 'Cache-Control': 'no-store' } });
  } catch { return authJson({ error: 'service_unavailable' }, 503); }
}
