import type { NextRequest } from 'next/server';
import { revokeKioskDevice } from '@/modules/attendance/server/kiosk';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Revokes a device. The row is kept; the tablet reads "disconnected" from now on. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ deviceId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { deviceId } = await params;
    const result = await revokeKioskDevice(request, deviceId);
    return 'device' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerKioskDeviceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
