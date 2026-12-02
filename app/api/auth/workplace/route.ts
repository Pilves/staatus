import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { db } from '@/db/client';
import { business } from '@/db/schema';
import { authorizeIdentity, resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson, sessionCookieName, setSessionCookie } from '@/lib/auth/http';
import { revokeSession, validateSession } from '@/lib/auth/session';
import { createHandoff, redeemHandoff } from '@/lib/auth/workplaces';

/**
 * One-click switch between a person's workplaces (lib/auth/workplaces.ts).
 *
 * POST, on the tenant host the person is signed in to: mints a handoff token
 * for another business they belong to and answers the URL to open.
 * GET, on the target host: spends the token, sets that host's own session
 * cookie and lands on `/`, which routes to the workspace for the role held
 * there. A spent or expired token lands on `/` too, which asks for sign-in.
 */

const switchSchema = z.object({ businessId: z.string().uuid() }).strict();

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const host = await resolveAuthHost(request);
    if (!host || host.kind !== 'tenant') return authJson({ error: 'not_found' }, 404);

    const token = request.cookies.get(sessionCookieName())?.value;
    const identity = token ? await validateSession(token) : null;
    if (!token || !identity) return authJson({ error: 'unauthorized' }, 401);
    if (!await authorizeIdentity(identity, host)) return authJson({ error: 'forbidden' }, 403);

    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = switchSchema.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);

    // `business` has no RLS (tenant root); membership is checked in createHandoff.
    const [target] = await db.select({ subdomain: business.subdomain }).from(business)
      .where(eq(business.id, parsed.data.businessId)).limit(1);
    const handoff = target ? await createHandoff(token, identity.id, parsed.data.businessId) : null;
    if (!target || !handoff) return authJson({ error: 'forbidden' }, 403);

    // The current host already parsed as `<label>.<root>`; swap the label and
    // keep the root and any port, so dev on a custom port works too.
    const current = request.headers.get('host')!;
    const scheme = process.env.NODE_ENV === 'production' ? 'https' : 'http';
    const url = `${scheme}://${target.subdomain}.${current.slice(current.indexOf('.') + 1)}`
      + `/api/auth/workplace?token=${handoff}`;
    return authJson({ url });
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

function toHome(): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: '/', 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: NextRequest) {
  const host = await resolveAuthHost(request).catch(() => null);
  if (!host || host.kind !== 'tenant') return authJson({ error: 'not_found' }, 404);

  // Only a navigation from a sibling host of ours may sign this browser in; a
  // link on another site, or a pasted URL, must not (login CSRF). Browsers
  // that send no Fetch Metadata fall back to the token's 60 s single use.
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-site' && site !== 'same-origin') return toHome();

  try {
    const session = await redeemHandoff(request.nextUrl.searchParams.get('token') ?? '', host.businessId);
    if (!session) return toHome();

    const previous = request.cookies.get(sessionCookieName())?.value;
    if (previous) await revokeSession(previous);

    const response = toHome();
    setSessionCookie(response, session.token, session.expiresAt);
    return response;
  } catch {
    return toHome();
  }
}
