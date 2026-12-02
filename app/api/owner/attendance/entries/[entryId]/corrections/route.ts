import type { NextRequest } from 'next/server';
import { listCorrections } from '@/modules/attendance/server/corrections';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** One entry's append-only audit, oldest first. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ entryId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { entryId } = await params;
    const result = await listCorrections(request, entryId);
    return 'corrections' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
