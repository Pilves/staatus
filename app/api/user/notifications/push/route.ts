import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { deletePushSubscription, savePushSubscription } from '@/lib/notifications/push';
import { settingsError } from '@/lib/notifications/http';

/** Enables (POST) or disables (DELETE) Web Push for this browser. */
async function handle(request: NextRequest, action: typeof savePushSubscription) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await action(request, body.data);
    return 'ok' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('notificationPushSubscription');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export const POST = (request: NextRequest) => handle(request, savePushSubscription);
export const DELETE = (request: NextRequest) => handle(request, deletePushSubscription);
