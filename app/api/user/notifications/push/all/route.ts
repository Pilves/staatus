import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { settingsError } from '@/lib/notifications/http';
import { enablePushForAll } from '@/lib/notifications/push';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await enablePushForAll(request);
    return 'ok' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('notificationPushSubscription');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
