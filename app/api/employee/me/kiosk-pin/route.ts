import type { NextRequest } from 'next/server';
import { setMyKioskPin } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** The signed-in employee sets or clears their own kiosk PIN: `{ pin: "1234" | null }` → `{ set }`. */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setMyKioskPin(request, body.data);
    return 'set' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('kioskPinWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
