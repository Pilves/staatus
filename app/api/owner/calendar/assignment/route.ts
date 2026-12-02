import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { errorStatus } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { assignCalendarPosition, checkCalendarPosition } from '@/modules/scheduling/server/calendar-assignment';
/** The rules check before the first save; it never writes. */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await checkCalendarPosition(request, Object.fromEntries(request.nextUrl.searchParams));
    return authJson(result, 'error' in result ? errorStatus(result.error ?? 'invalid_request') : 200);
  } catch {
    logAdminFailure('ownerManagementRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await assignCalendarPosition(request, body.data);
    return authJson(result, 'error' in result ? errorStatus(result.error ?? 'invalid_request') : 200);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
