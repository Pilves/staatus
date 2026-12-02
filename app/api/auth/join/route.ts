import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { requestToJoin } from '@/lib/people/join-link';

// A team on one café's Wi-Fi joins from one address, so the allowance is a
// team's, not a person's; the waiting-list ceiling bounds what is left.
const JOINS_PER_CLIENT = 20;

// The join page (`/join#token=…`) posts here on the tenant host. It writes a
// request for the owner and nothing else (ADR 0060).
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'join', JOINS_PER_CLIENT);
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const result = await requestToJoin(request, body.data, locale);
    if ('ok' in result) return authJson(result, 202);
    return authJson(result, result.error === 'join_full' ? 409 : 400);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
