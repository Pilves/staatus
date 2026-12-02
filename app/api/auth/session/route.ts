import type { NextRequest } from 'next/server';
import { authorizeIdentity, resolveAuthHost } from '@/lib/auth/access';
import { authJson, sessionCookieName } from '@/lib/auth/http';
import { validateSession } from '@/lib/auth/session';

export async function GET(request: NextRequest) {
  try {
    const host = await resolveAuthHost(request);
    if (!host) return authJson({ error: 'not_found' }, 404);

    const token = request.cookies.get(sessionCookieName())?.value;
    const identity = token ? await validateSession(token) : null;
    if (!identity) return authJson({ error: 'unauthorized' }, 401);

    const access = await authorizeIdentity(identity, host);
    if (!access) return authJson({ error: 'unauthorized' }, 401);

    return authJson({ user: identity, access });
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
