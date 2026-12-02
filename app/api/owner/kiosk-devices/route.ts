import type { NextRequest } from 'next/server';
import { enrolKioskDevice } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson, setKioskCookie } from '@/lib/auth/http';
import { endBrowserSession } from '@/lib/auth/session';
import { logAdminFailure } from '@/lib/logging';

/**
 * Turns the browser making this request into a kiosk: `{ locationId, name }`
 * → the device row, with the token set as a long-lived httpOnly cookie on
 * this response and nowhere else. The same response signs the owner out of
 * this browser: a tablet left at the door must not open `/owner` for whoever
 * picks it up. The page then navigates to `/kiosk`.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await enrolKioskDevice(request, body.data);
    if ('error' in result) return attendanceError(result.error);
    const response = authJson({ device: result.device }, 201);
    setKioskCookie(response, result.token);
    await endBrowserSession(request, response);
    return response;
  } catch {
    logAdminFailure('ownerKioskDeviceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
