import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { retryCalendarSync, type CalendarRetryError } from '@/modules/scheduling/server/calendar/retry';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';

/**
 * Statuses that belong to this operation only, mapped here rather than in
 * `lib/http/owner.ts` for the same reason as the generate route:
 * `calendar_not_configured` is the deployment's own state, not the request's.
 */
const statuses: Partial<Record<CalendarRetryError, number>> = {
  not_published: 409,
  calendar_not_configured: 503,
};

/**
 * Re-queues Google Calendar sync for one published period (§3.5 "retry all
 * failed"). The body is not read; `businessId` comes from `ownerAccess`, which
 * reparses the actual host, so no caller can name the tenant it syncs.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId } = await params;
    const result = await retryCalendarSync(request, periodId);
    if ('retry' in result) return authJson(result);
    const status = statuses[result.error];
    return status === undefined ? apiError(result.error) : authJson({ error: result.error }, status);
  } catch {
    logAdminFailure('ownerCalendarRetry');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
