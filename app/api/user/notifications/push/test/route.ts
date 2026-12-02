import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { sendTestPush } from '@/lib/notifications/push';
import { settingsError } from '@/lib/notifications/http';

/** Queues a test notification to this browser; delivery is the worker's. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await sendTestPush(request, body.data);
    return 'ok' in result ? authJson(result, 202) : settingsError(result.error);
  } catch {
    logAdminFailure('notificationPushTest');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
