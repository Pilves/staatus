import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { markNotificationsRead } from '@/lib/notifications/inbox';

const statuses = { unauthorized: 401, forbidden: 403, not_found: 404 } as const;

/** Marks the caller's own notifications read (§3.7); the user comes from the session. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await markNotificationsRead(request);
    return 'read' in result ? authJson(result) : authJson({ error: result.error }, statuses[result.error]);
  } catch {
    logAdminFailure('employeeNotificationRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
