import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { addCalendarPositions, changeCalendarPositions } from '@/modules/scheduling/server/calendar-positions';
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await addCalendarPositions(request, body.data);
    return 'error' in result
      ? apiError(result.error ?? 'invalid_request')
      : authJson(result, 201);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
/** One day's open positions at one time: new hours, break and number, or none. */
export async function PATCH(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request, 4 * 1024 * 1024);
    if ('error' in body) return body.error;
    const result = await changeCalendarPositions(request, body.data);
    return 'error' in result
      ? apiError(result.error ?? 'invalid_request')
      : authJson(result);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
