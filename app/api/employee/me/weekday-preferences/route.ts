import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { saveMyWeekdays } from '@/modules/scheduling/server/weekday-preferences';

export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await saveMyWeekdays(request, body.data);
    return result.error ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
