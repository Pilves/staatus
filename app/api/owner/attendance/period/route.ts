import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { getPeriodAttendance } from '@/modules/attendance/server/report';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/**
 * Totals per employee over `?from=YYYY-MM-DD&to=YYYY-MM-DD`, both ends
 * included, with an optional `&locationId=`. A range longer than 92 days is
 * refused as `invalid_request`.
 */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const result = await getPeriodAttendance(request, query);
    return 'employees' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
