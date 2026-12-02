import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { readShiftHistory } from '@/modules/scheduling/server/shift-changes';

/** Who changed this shift, across its versions; owners and the location's managers. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { shiftId } = await params;
    const result = await readShiftHistory(request, shiftId);
    return 'entries' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerManagementRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
