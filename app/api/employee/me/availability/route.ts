import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { addMyAvailability, removeMyAvailability } from '@/modules/scheduling/server/employee-availability';
import { apiError } from '@/lib/http/owner';

// The refusals the portal words for the employee; everything else is the
// shared scheduling map.
const refusals: Record<string, number> = { out_of_range: 400, on_leave: 409, already_set: 409, on_shift: 409 };

/**
 * The signed-in employee's own availability entries, by day or by hour.
 *
 * POST `{ available, startDate, endDate, startTime, endTime }` writes one entry
 * per date (201), replacing theirs on those dates. A date with a live published
 * shift answers 409 `on_shift` with that shift. DELETE `?id=` removes one.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await addMyAvailability(request, body.data);
    if ('entries' in result) return authJson(result, 201);
    return result.error in refusals ? authJson(result, refusals[result.error]) : apiError(result.error);
  } catch {
    logAdminFailure('employeeAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await removeMyAvailability(request, request.nextUrl.searchParams.get('id'));
    if ('entry' in result) return authJson(result);
    return result.error in refusals ? authJson(result, refusals[result.error]) : apiError(result.error);
  } catch {
    logAdminFailure('employeeAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
