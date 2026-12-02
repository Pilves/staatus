import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { precheckShift } from '@/modules/scheduling/server/precheck-read';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId, shiftId } = await params;
    const result = await precheckShift(request, periodId, shiftId);
    return 'precheck' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerManagementRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
