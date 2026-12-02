import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import {
  reviewCalendar,
  applyCalendarReview,
} from '@/modules/scheduling/server/calendar-publication';

export async function GET(request: NextRequest) {
  try {
    const result = await reviewCalendar(
      request,
      request.nextUrl.searchParams.get('venue') ?? '',
    );
    return 'error' in result
      ? apiError(result.error ?? 'invalid_request')
      : authJson(result);
  } catch {
    logAdminFailure('ownerRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await applyCalendarReview(request, body.data);
    return 'error' in result
      ? result.error === 'review_stale'
        ? authJson(result, 409)
        : apiError(result.error ?? 'invalid_request')
      : authJson(result);
  } catch {
    logAdminFailure('ownerPublishWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
