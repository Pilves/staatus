import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { listLeaveRequests } from '@/modules/scheduling/server/leave';
import { apiError } from '@/lib/http/owner';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listLeaveRequests(request);
    return 'requests' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLeaveRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
