import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson, setSessionCookie } from '@/lib/auth/http';
import { isValidPassword } from '@/lib/auth/password';
import { resetPassword } from '@/lib/auth/password-reset';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';

const resetSchema = z.object({
  token: z.string().max(256),
  password: z.string().refine(isValidPassword),
});

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'reset-password');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = resetSchema.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);

    if (!await resolveAuthHost(request)) return authJson({ error: 'not_found' }, 404);

    const reset = await resetPassword(parsed.data.token, parsed.data.password);
    if (!reset) return authJson({ error: 'invalid_or_expired_token' }, 400);

    const response = authJson({ ok: true });
    setSessionCookie(response, '', new Date(0));
    return response;
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
