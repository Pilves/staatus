import type { NextRequest } from 'next/server';
import { clockIn, getMyToday } from '@/modules/attendance/server/clock';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await getMyToday(request);
    return 'shifts' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('employeeAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await clockIn(request, body.data);
    return 'entry' in result ? authJson(result, 201) : attendanceError(result.error);
  } catch {
    logAdminFailure('employeeAttendanceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
