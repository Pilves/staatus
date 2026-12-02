import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { respondToSwap, withdrawSwap } from '@/modules/scheduling/server/swaps';

/** The colleague's answer: `{ decision: 'accept' | 'decline' }`. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ swapId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { swapId } = await params;
    const result = await respondToSwap(request, swapId, body.data);
    return 'swap' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeSwapWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** The requester takes an undecided offer or claim back; nothing is assigned. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ swapId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { swapId } = await params;
    const result = await withdrawSwap(request, swapId);
    return 'swap' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeSwapWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
