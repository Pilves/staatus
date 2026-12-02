import type { NextRequest } from 'next/server';
import { kioskClock } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Kiosk step three: `{ employeeId, pin, action: 'in' | 'out' }` → the entry written (§3b.4). */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await kioskClock(request, body.data);
    return 'entry' in result ? authJson(result, 201) : attendanceError(result.error);
  } catch {
    logAdminFailure('kioskClockWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
