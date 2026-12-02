import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { readChannelOutcomes, sendChannelTest } from '@/lib/notifications/channel-test';
import { settingsError } from '@/lib/notifications/http';

/** The last delivery on each of the caller's external channels. */
export async function GET(request: NextRequest) {
  try {
    const result = await readChannelOutcomes(request);
    return 'outcomes' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('employeeNotificationOutcomes');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Queues one `channel_test` on the named channel; delivery is the worker's. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await sendChannelTest(request, body.data);
    if ('ok' in result) return authJson(result, 202);
    if (result.error === 'pending_link') return authJson(result, 409);
    if (result.error === 'rate_limited') return authJson(result, 429);
    return settingsError(result.error);
  } catch {
    logAdminFailure('employeeNotificationTest');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
