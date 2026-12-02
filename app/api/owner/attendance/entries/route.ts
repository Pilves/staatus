import type { NextRequest } from 'next/server';
import { createEntry } from '@/modules/attendance/server/corrections';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/**
 * A time entry the manager writes by hand:
 * `{ employeeId, locationId, clockedInAt, clockedOutAt, shiftId?, reason }`.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createEntry(request, body.data);
    return 'entry' in result ? authJson(result, 201) : attendanceError(result.error);
  } catch {
    // There is no owner attendance write key in `lib/logging-core.ts` yet, so
    // this failure is logged as the owner shift write key.
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
