import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { createMyEntry } from '@/modules/attendance/server/corrections';
import { attendanceError } from '@/modules/attendance/server/http';

/** The times of the caller's own recent shift that has no entry: `{ shiftId, clockedInAt, clockedOutAt, reason }`. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createMyEntry(request, body.data);
    return 'entry' in result ? authJson(result, 201) : attendanceError(result.error);
  } catch {
    logAdminFailure('employeeAttendanceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
