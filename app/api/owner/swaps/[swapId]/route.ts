import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { decideSwap } from '@/modules/scheduling/server/swaps';

/** The manager's decision: `{ decision: 'approve' | 'decline' }`. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ swapId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { swapId } = await params;
    const result = await decideSwap(request, swapId, body.data);
    return 'swap' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerSwapWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
