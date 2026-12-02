import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { fulfilErasureRequest, withdrawErasureRequest } from '@/lib/gdpr/requests';
import { apiError } from '@/lib/http/owner';

/** Executes the erasure. No body: the subject comes from the logged request. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { requestId } = await params;
    const result = await fulfilErasureRequest(request, requestId);
    return 'request' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerGdprWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Withdraws a mistakenly-filed request. The row stays, marked withdrawn (§2.5). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { requestId } = await params;
    const result = await withdrawErasureRequest(request, requestId);
    return 'request' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerGdprWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
