import type { NextRequest } from 'next/server';
import { clockOut } from '@/modules/attendance/server/clock';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

// Its own route rather than a DELETE on the entry: an employee closes their
// open entry and never names one, so there is no id to address (§2 "HTTP").
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await clockOut(request, body.data);
    return 'entry' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('employeeAttendanceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
