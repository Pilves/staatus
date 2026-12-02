import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { correctMyEntry } from '@/modules/attendance/server/corrections';
import { attendanceError } from '@/modules/attendance/server/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ entryId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await correctMyEntry(request, (await params).entryId, body.data);
    return 'entry' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('employeeAttendanceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
