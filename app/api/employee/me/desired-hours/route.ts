import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { saveMyHoursWish } from '@/modules/scheduling/server/employee-hours';
import { apiError } from '@/lib/http/owner';

/**
 * Sets the signed-in employee's hours wish (§3.8, ADR 0019). Body
 * `{ hours: number | null, inputBasis?: "month" }`; null clears it. When
 * the input is monthly the server converts against the current workplace basis. Write only: the page reads the
 * current value and the owner's range through `readMyHoursWish`.
 */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await saveMyHoursWish(request, body.data);
    if ('wish' in result) return authJson(result);
    // Outside the owner's min/max: the form shows the range, so this is a 400.
    return result.error === 'out_of_range' ? authJson(result, 400) : apiError(result.error);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
