import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { addMyDayOff, removeMyDayOff } from '@/modules/scheduling/server/employee-days-off';
import { apiError } from '@/lib/http/owner';

// The day-off refusals the portal words for the employee; everything else is
// the shared scheduling map.
const refusals: Record<string, number> = { out_of_range: 400, on_leave: 409, already_set: 409, on_shift: 409 };

/**
 * The signed-in employee's own days off (§3.8 "Days off", ADR 0019).
 *
 * POST `{ date }` marks a whole day unavailable: 201 when new, 200 when it was
 * already theirs. A day with a live published shift answers 409 `on_shift`
 * with that shift, so the portal can say "you are on shift — ask for a swap".
 * DELETE `?date=` clears a day the employee set; the owner's and leave's stay.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await addMyDayOff(request, body.data);
    if ('dayOff' in result) return authJson({ dayOff: result.dayOff }, result.created ? 201 : 200);
    return result.error in refusals ? authJson(result, refusals[result.error]) : apiError(result.error);
  } catch {
    logAdminFailure('employeeAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await removeMyDayOff(request, request.nextUrl.searchParams.get('date'));
    if ('dayOff' in result) return authJson(result);
    return result.error in refusals ? authJson(result, refusals[result.error]) : apiError(result.error);
  } catch {
    logAdminFailure('employeeAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
