import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { getDailyAttendance } from '@/modules/attendance/server/report';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/**
 * One calendar day of actual against scheduled: `?date=YYYY-MM-DD` and an
 * optional `&locationId=`, in the tenant's time zone.
 *
 * The query object is handed to the operation whole rather than picked apart
 * here: the schema there is `.strict`, so a misspelt parameter is a refusal
 * and not a silently ignored filter.
 */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const result = await getDailyAttendance(request, query);
    return 'rows' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
