import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { settingsError } from '@/lib/notifications/http';
import { markStaffNotificationsRead } from '@/lib/notifications/inbox';

/** Marks the updates the owner or manager bell showed read: `{ ids }` (§3.7). The user comes from the session. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await markStaffNotificationsRead(request, body.data);
    return 'read' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('ownerNotificationRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
