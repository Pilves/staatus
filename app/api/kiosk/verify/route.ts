import type { NextRequest } from 'next/server';
import { kioskVerifyPin } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Kiosk step two: `{ employeeId, pin }` → who this is and whether they are clocked in (§3b.4). */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await kioskVerifyPin(request, body.data);
    return 'employee' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('kioskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
