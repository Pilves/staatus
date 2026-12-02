import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { decideLeaveRequest } from '@/modules/scheduling/server/leave';
import { apiError } from '@/lib/http/owner';

/** Approve or decline one request. The body carries the decision, nothing else. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ leaveRequestId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { leaveRequestId } = await params;
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await decideLeaveRequest(request, leaveRequestId, body.data);
    return 'request' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLeaveWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
