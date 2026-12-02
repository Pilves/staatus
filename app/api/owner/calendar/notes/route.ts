import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { createCalendarNote, readCalendarNotes } from '@/modules/scheduling/server/calendar-notes';
export async function GET(request: NextRequest) {
  try {
    const result = await readCalendarNotes(request, { venue: request.nextUrl.searchParams.get('venue'), date: request.nextUrl.searchParams.get('date') });
    return 'error' in result ? apiError(result.error ?? 'invalid_request') : authJson(result);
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
    const result = await createCalendarNote(request, body.data);
    return 'error' in result ? apiError(result.error ?? 'invalid_request') : authJson(result, 201);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
