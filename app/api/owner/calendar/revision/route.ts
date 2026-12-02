import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { calendarRevision } from '@/modules/scheduling/server/calendar-revision';

/** The open Schedule's "has anyone changed this?" check. It never writes. */
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  try {
    const result = await calendarRevision(request, query.get('venue') ?? '', query.get('date') ?? '', query.get('view') ?? '');
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
