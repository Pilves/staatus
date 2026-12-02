import type { NextRequest } from 'next/server';
import { correctEntry } from '@/modules/attendance/server/corrections';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Correct one entry's clocks: `{ clockedInAt?, clockedOutAt?, reason }`. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ entryId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { entryId } = await params;
    const result = await correctEntry(request, entryId, body.data);
    return 'entry' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
