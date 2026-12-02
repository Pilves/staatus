import type { NextRequest } from 'next/server';
import { confirmOwnerEmailChange } from '@/lib/admin/owner-email-change';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';

/** Confirms an admin-requested login email change from its mailed link (ADR 0052). */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  // The body carries a password: limited per client like every credential endpoint.
  const limit = checkAuthRateLimit(request, 'confirm-email');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await confirmOwnerEmailChange(request, body.data);
    if (!('error' in result)) return authJson(result);
    return authJson(result, result.error === 'email_taken' ? 409 : 400);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
