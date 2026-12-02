import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { saveMyPreference } from '@/modules/scheduling/server/employee-preferences';
import { apiError } from '@/lib/http/owner';

/**
 * Sets the signed-in employee's own scheduling preference (§3.8).
 *
 * Write only: the page server-renders the current value through
 * `readMyPreference`, so a GET here would be a second way to say the same
 * thing with no caller. The employee is resolved from the session inside the
 * operation, so the body carries the preference and nothing else — there is no
 * employee id to spoof.
 */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await saveMyPreference(request, body.data);
    return 'preference' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
