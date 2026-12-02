import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { saveAlertSettings } from '@/modules/attendance/server/alert-settings';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Replaces one location's manager alert switches: the owner for any location, a manager for their own. */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, 4_096);
    if ('error' in body) return body.error;
    const result = await saveAlertSettings(request, body.data);
    return 'settings' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerSettingsWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
