import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { listMyCoverRequests } from '@/modules/scheduling/server/cover';

/** The caller's own undecided requests to cover a shift (ADR 0068). */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listMyCoverRequests(request);
    return 'requests' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeCoverRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
