import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { addAvailabilityException, markAvailable, removeAvailabilityException } from '@/modules/scheduling/server/availability';
import { apiError } from '@/lib/http/owner';

// Mark available's refusals; everything else is the shared map.
const refusals: Record<string, number> = { on_leave: 409, weekday_cannot: 409 };

// One POST for every write: an exception is added by its fields, removed by
// `removeId`, or a run of days marked available by `markAvailable: true`.
// Everything in this app writes over POST, including deletions.
export async function POST(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { employeeId } = await params;
    const data = body.data as { removeId?: unknown; markAvailable?: unknown };
    const result = typeof data?.removeId === 'string'
      ? await removeAvailabilityException(request, employeeId, data.removeId)
      : data?.markAvailable === true
        ? await markAvailable(request, employeeId, data)
        : await addAvailabilityException(request, employeeId, data);
    if ('availability' in result) return authJson(result);
    return result.error in refusals ? authJson(result, refusals[result.error]) : apiError(result.error);
  } catch {
    logAdminFailure('ownerAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
