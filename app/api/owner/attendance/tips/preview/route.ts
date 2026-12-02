import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { previewTipPool } from '@/modules/attendance/server/tips';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/**
 * The tip split as it would be saved, computed on the server and stored nowhere:
 * `{ locationId, from, to, total, kitchenPercent, kitchenEmployeeIds }`.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    // Room for a roster of kitchen ids beyond the default 4 KB.
    const body = await readAuthJson(request, 32_768);
    if ('error' in body) return body.error;
    const result = await previewTipPool(request, body.data);
    if ('preview' in result) return authJson(result);
    const { error, ...extra } = result;
    return attendanceError(error, extra);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
