import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { listSwapApprovals } from '@/modules/scheduling/server/swaps';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listSwapApprovals(request);
    return 'requests' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerSwapRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
