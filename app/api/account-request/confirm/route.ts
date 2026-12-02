import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { isValidPassword } from '@/lib/auth/password';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { isSignupHost } from '@/lib/auth/signup-host';
import { completeWorkspaceSignup } from '@/lib/auth/workspace-signup';

const confirmation = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().refine(isValidPassword),
  privacyAccepted: z.literal(true),
}).strict();

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  if (!isSignupHost(request.headers.get('host'))) return authJson({ error: 'not_found' }, 404);
  const limit = checkAuthRateLimit(request, 'confirm-workspace');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = confirmation.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);
    const result = await completeWorkspaceSignup(parsed.data.token, parsed.data.password);
    if ('error' in result) return authJson(result, result.error === 'subdomain_unavailable' ? 409 : 400);
    return authJson(result, 201);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
