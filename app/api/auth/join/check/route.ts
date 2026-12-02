import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { checkJoinLink } from '@/lib/people/join-link';

// Every page load asks once, so the allowance is a few times the join's.
const CHECKS_PER_CLIENT = 60;

// Whether the link in the join page's fragment still works, asked before the
// form is shown. A POST so the token never sits in a URL or a log.
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'join-check', CHECKS_PER_CLIENT);
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await checkJoinLink(request, body.data);
    return authJson(result, 'ok' in result ? 200 : 400);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
