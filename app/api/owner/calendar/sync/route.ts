import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { calendarSyncState } from '@/modules/scheduling/server/calendar/sync-state';

export async function GET(request: NextRequest) {
  try {
    const result = await calendarSyncState(request, request.nextUrl.searchParams.get('venue') ?? '');
    return 'error' in result ? apiError(result.error ?? 'invalid_request') : authJson(result);
  } catch {
    logAdminFailure('ownerRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
