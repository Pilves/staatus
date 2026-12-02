import type { NextRequest } from 'next/server';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson, sessionCookieName } from '@/lib/auth/http';
import { endBrowserSession } from '@/lib/auth/session';
import { forgetPushDevice } from '@/lib/notifications/push';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    if (!await resolveAuthHost(request)) return authJson({ error: 'not_found' }, 404);

    const token = request.cookies.get(sessionCookieName())?.value;
    // Before the session goes: it is what says whose device this was. The body
    // is optional and a failure here never blocks signing out.
    if (token && request.headers.get('content-type')?.startsWith('application/json')) {
      const body = await readAuthJson(request).catch(() => null);
      if (body && 'data' in body) await forgetPushDevice(request, body.data).catch(() => {});
    }

    const response = authJson({ ok: true });
    await endBrowserSession(request, response);
    return response;
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
