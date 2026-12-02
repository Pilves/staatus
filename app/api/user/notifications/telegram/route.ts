import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { requestTelegramLink } from '@/lib/notifications/settings';
import { settingsError } from '@/lib/notifications/http';

/**
 * Issues a fresh one-time `/start` deep link. POST, not GET: it rotates the
 * stored digest, so it is never safe to prefetch or replay.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await requestTelegramLink(request);
    return 'link' in result ? authJson(result, 201) : settingsError(result.error);
  } catch {
    // Also covers an unconfigured bot: the reason never reaches the client.
    logAdminFailure('notificationTelegramLink');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
