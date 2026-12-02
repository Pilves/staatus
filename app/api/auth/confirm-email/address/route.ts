import type { NextRequest } from 'next/server';
import { readOwnerEmailChangeAddress } from '@/lib/admin/owner-email-change';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';

/** The new address behind a confirmation link, shown before the password is asked for (ADR 0052). */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'confirm-email-address');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await readOwnerEmailChangeAddress(request, body.data);
    return authJson(result, 'email' in result ? 200 : 400);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
