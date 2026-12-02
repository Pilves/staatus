import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { respondToCover } from '@/modules/scheduling/server/cover';

/** The asked person's answer: `{ decision: 'accept' | 'decline' }`. Accepting fills nothing. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ requestId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { requestId } = await params;
    const result = await respondToCover(request, requestId, body.data);
    return 'cover' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeCoverWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
