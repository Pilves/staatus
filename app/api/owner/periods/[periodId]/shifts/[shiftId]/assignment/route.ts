import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { assignShift, unassignShift } from '@/modules/scheduling/server/draft';
import { apiError } from '@/lib/http/owner';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { periodId, shiftId } = await params;
    const result = await assignShift(request, periodId, shiftId, body.data);
    if ('shift' in result) return authJson(result);
    return apiError(result.error, 'warnings' in result ? { warnings: result.warnings } : undefined);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId, shiftId } = await params;
    const result = await unassignShift(request, periodId, shiftId);
    return 'shift' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
