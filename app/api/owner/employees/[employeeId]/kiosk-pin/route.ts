import type { NextRequest } from 'next/server';
import { setEmployeeKioskPin } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Owner sets or clears one person's kiosk PIN: `{ pin: "1234" | null }` → `{ set }`. The PIN is never read back. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { employeeId } = await params;
    const result = await setEmployeeKioskPin(request, employeeId, body.data);
    return 'set' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('kioskPinWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
