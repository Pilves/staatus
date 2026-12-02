import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { getTipPool } from '@/modules/attendance/server/tips';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** One saved pool with its allocation rows. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ poolId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { poolId } = await params;
    const result = await getTipPool(request, poolId);
    return 'pool' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
