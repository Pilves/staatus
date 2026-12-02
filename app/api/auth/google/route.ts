import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { consentReturnPath, googleConfig, hostLabel, packOAuthCookie, setOAuthCookie, setReturnCookie, startParameters } from '@/lib/auth/google';
import { invitationDigest } from '@/lib/auth/owner-invitation-state';
import { checkAuthRateLimit, LOGIN_MAX_CLIENT_FAILURES } from '@/lib/auth/rate-limit';

/**
 * Starts Google sign-in (the project documentation §3.6). A plain link
 * target, so there is no `Origin` to check — the CSRF protection is the state
 * cookie set here and required by the callback.
 *
 * This is the only rate-limited half of the flow. The callback cannot reach the
 * token endpoint without the cookie this route issues, and it consumes that
 * cookie once, so bounding starts bounds exchanges. A start has no failure to
 * count, so it takes login's per-client backstop rather than its per-address
 * lock: a team signing in from one café address must not lock the sixth out.
 */
export async function GET(request: NextRequest) {
  const config = googleConfig();
  if (!config) return authJson({ error: 'google_not_configured' }, 503);

  const limit = checkAuthRateLimit(request, 'google', LOGIN_MAX_CLIENT_FAILURES);
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    // Refuse before sending anyone to Google: the callback returns to this host
    // and nowhere else, so a host that can never hold a session starts nothing.
    if (!await resolveAuthHost(request)) return authJson({ error: 'not_found' }, 404);

    const label = hostLabel(request.headers.get('host'), config.rootDomain);
    if (!label) return authJson({ error: 'not_found' }, 404);

    const start = startParameters(config, label);
    const response = new NextResponse(null, {
      status: 303,
      headers: { Location: start.authorizationUrl, 'Cache-Control': 'no-store' },
    });
    setOAuthCookie(response, packOAuthCookie(start));
    // Signing in to approve an AI app comes back to its consent screen.
    setReturnCookie(response, consentReturnPath(request.nextUrl.searchParams.get('next')) ?? '');
    return response;
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

const invitationStart = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  kind: z.enum(['owner', 'employee']),
  // The invitation page's privacy notice, acknowledged as the password path requires (§2.5).
  privacyAccepted: z.literal(true),
}).strict();

/**
 * Starts Google sign-in that accepts an invitation (ADR 0063). The token lives
 * in the page's fragment, so the page posts it here rather than linking with it
 * in a URL; its digest goes into the state cookie and the answer is where to
 * send the browser. Rate-limited in the accept endpoint's own bucket: starting
 * is the one step of this acceptance a caller can repeat, as posting a password
 * is there.
 */
export async function POST(request: NextRequest) {
  const config = googleConfig();
  if (!config) return authJson({ error: 'google_not_configured' }, 503);
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'accept-invitation');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = invitationStart.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);

    if ((await resolveAuthHost(request))?.kind !== 'tenant') return authJson({ error: 'not_found' }, 404);
    const label = hostLabel(request.headers.get('host'), config.rootDomain);
    if (!label) return authJson({ error: 'not_found' }, 404);

    const start = startParameters(config, label);
    const response = authJson({ location: start.authorizationUrl });
    setOAuthCookie(response, packOAuthCookie(start, { kind: parsed.data.kind, tokenHash: invitationDigest(parsed.data.token) }));
    return response;
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
