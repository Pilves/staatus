import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { recordLeave } from '@/modules/scheduling/server/leave';
import { apiError } from '@/lib/http/owner';

/** Records leave for this person, saved approved. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { employeeId } = await params;
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await recordLeave(request, employeeId, body.data);
    return 'request' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLeaveWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
