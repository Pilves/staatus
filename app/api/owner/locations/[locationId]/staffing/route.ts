import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { removeStaffingTarget, saveStaffingTarget } from '@/modules/scheduling/server/staffing';

// One POST for both writes: a target is created or updated by its fields, or
// removed by `removeId`.
export async function POST(request: NextRequest, { params }: { params: Promise<{ locationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { locationId } = await params;
    const data = body.data as { removeId?: unknown };
    const result = typeof data?.removeId === 'string'
      ? await removeStaffingTarget(request, locationId, data.removeId)
      : await saveStaffingTarget(request, locationId, data);
    return 'staffing' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerStaffingWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
