import { NextResponse, type NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { dismissCalendarPrompt } from '@/modules/scheduling/server/calendar/prompt';
import { apiError } from '@/lib/http/owner';

/** "Not now" on the Overview's Connect Google Calendar card. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await dismissCalendarPrompt(request);
    if ('error' in result) return apiError(result.error);
    return new NextResponse(null, { status: 303, headers: { Location: '/manager', 'Cache-Control': 'no-store' } });
  } catch { return authJson({ error: 'service_unavailable' }, 503); }
}
