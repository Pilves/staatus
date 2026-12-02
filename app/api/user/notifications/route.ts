import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { readNotificationSettings, saveNotificationChannel } from '@/lib/notifications/settings';
import { settingsError } from '@/lib/notifications/http';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await readNotificationSettings(request);
    return 'settings' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('notificationSettingsRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await saveNotificationChannel(request, body.data);
    return 'settings' in result ? authJson(result) : settingsError(result.error);
  } catch {
    logAdminFailure('notificationSettingsWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
