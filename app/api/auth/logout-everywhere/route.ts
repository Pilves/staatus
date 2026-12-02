import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { logAdminFailure } from '@/lib/logging';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson, sessionCookieName, setSessionCookie } from '@/lib/auth/http';
import { signOutEverywhere } from '@/lib/auth/sign-out-everywhere';

const input = z.object({ scope: z.enum(['browsers', 'browsers-and-apps']) }).strict();

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const host = await resolveAuthHost(request);
    if (!host) return authJson({ error: 'not_found' }, 404);
    const token = request.cookies.get(sessionCookieName())?.value;
    if (!token) return authJson({ error: 'unauthorized' }, 401);
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = input.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);
    const result = await signOutEverywhere(token, host, parsed.data.scope);
    if (result !== 'signed_out') return authJson({ error: result }, result === 'unauthorized' ? 401 : 403);
    const response = authJson({ ok: true });
    setSessionCookie(response, '', new Date(0));
    return response;
  } catch {
    logAdminFailure('signOutEverywhere');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
