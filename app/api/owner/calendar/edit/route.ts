import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { prepareCalendarDay, readCalendarDay } from '@/modules/scheduling/server/calendar-edit';
/** Opening an existing shift is an authorized read, never a draft preparation. */
export async function GET(request: NextRequest) {
  try {
    const result = await readCalendarDay(request, Object.fromEntries(request.nextUrl.searchParams));
    return 'error' in result ? apiError(result.error ?? 'invalid_request') : authJson(result);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await prepareCalendarDay(request, body.data);
    return 'error' in result
      ? apiError(result.error ?? 'invalid_request')
      : authJson(result);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
