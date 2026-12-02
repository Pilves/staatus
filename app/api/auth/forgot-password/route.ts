import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { enqueuePasswordReset } from '@/lib/jobs/password-reset';

const forgotSchema = z.object({ email: z.string().trim().toLowerCase().email().max(320) });

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'forgot-password');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = forgotSchema.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);
    if (!await resolveAuthHost(request)) return authJson({ error: 'not_found' }, 404);

    // Queue every valid address; account lookup belongs to the worker, not the response path.
    await enqueuePasswordReset({
      email: parsed.data.email,
      origin: request.headers.get('origin')!,
      locale: request.cookies.get('locale')?.value === 'et' ? 'et' : 'en',
    });
    return authJson({ ok: true }, 202);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
