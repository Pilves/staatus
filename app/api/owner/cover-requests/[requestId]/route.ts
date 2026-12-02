import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { decideCover } from '@/modules/scheduling/server/cover';

/**
 * The manager's decision: `{ decision: 'withdraw' }`, or
 * `{ decision: 'confirm', acknowledge?, createDraft? }`, which assigns the
 * person in the next version's draft after checking every rule again.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ requestId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { requestId } = await params;
    const result = await decideCover(request, requestId, body.data);
    if ('cover' in result) return authJson(result);
    return apiError(result.error, result.warnings ? { warnings: result.warnings } : undefined);
  } catch {
    logAdminFailure('ownerCoverWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
