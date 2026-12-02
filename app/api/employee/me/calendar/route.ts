import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { saveMyCalendar } from '@/modules/scheduling/server/employee-calendar';
import { apiError } from '@/lib/http/owner';

/**
 * Sets how Google Calendar is used for the signed-in employee (§3.5, §3.8).
 * Body `{ mode: 'off' | 'own' | 'team', email?: string }`; the address is
 * required for `own` and `team`. Write only: the page server-renders the
 * current value through `readMyCalendar`. Google is reached from the worker,
 * so its state never decides this answer.
 */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await saveMyCalendar(request, body.data);
    return 'calendar' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
