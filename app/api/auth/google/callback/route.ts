import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { NextResponse, type NextRequest } from 'next/server';
import { db } from '@/db/client';
import { user } from '@/db/schema';
import { acceptOwnerInvitationWithGoogle } from '@/lib/admin/owner-invitations';
import { authorizeIdentity, resolveAuthHost } from '@/lib/auth/access';
import { sameMailbox } from '@/lib/auth/google-account';
import { authJson, setSessionCookie } from '@/lib/auth/http';
import {
  CALLBACK_PATH,
  exchangeCode,
  CALLBACK_LABEL,
  googleConfig,
  hostLabel,
  hostOrigin,
  oauthCookieName,
  readIdentity,
  readOAuthCookie,
  readState,
  setOAuthCookie,
  stateMatchesCookie,
  type GoogleConfig,
  type GoogleIdentity,
  readReturnCookie,
  setReturnCookie,
  type OAuthInvitation,
} from '@/lib/auth/google';
import { createSession } from '@/lib/auth/session';
import { acceptEmployeeInvitationWithGoogle } from '@/lib/people/employee-invitations';
import { resolveBusinessId } from '@/lib/tenant/resolver';

/**
 * Finishes Google sign-in (the project documentation §3.6).
 *
 * Google allows no wildcard in a redirect URI, so every login lands on the one
 * registered host. When the signed `state` names a different platform host,
 * this route is only a relay: it forwards Google's `code` and `state` to that
 * host's own copy of this route, which is where the login's cookie — and
 * therefore the host-only session cookie it becomes — actually lives. The relay
 * hop carries the authorization code in a URL, which is what PKCE makes safe:
 * the code is worthless without the verifier in the finishing host's cookie.
 *
 * The bounce target is never taken from the request. It is rebuilt from a label
 * we signed, re-checked against the reserved-label rules and the tenant map, so
 * it cannot leave the platform.
 */

function redirect(location: string, clearOAuthCookie = true): NextResponse {
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
  if (clearOAuthCookie) setOAuthCookie(response, '');
  return response;
}

/** Relative, so the response needs no scheme or port the request may not carry. */
function toLogin(error: string): NextResponse {
  return redirect(`/login?error=${error}`);
}

/**
 * Back to the invitation page with what went wrong. No token in the URL: the
 * page kept it for this tab, so the person can try another way at once.
 */
function toInvitation({ kind }: OAuthInvitation, error: string): NextResponse {
  return redirect(`/accept-invitation?kind=${kind}&error=${error}`);
}

async function signIn(userId: string, next: string | null): Promise<NextResponse> {
  const session = await createSession(userId);
  const response = redirect(next ?? '/');
  if (next) setReturnCookie(response, '');
  setSessionCookie(response, session.token, session.expiresAt);
  return response;
}

/**
 * Accepts the invitation the cookie carries with the verified Google identity
 * (ADR 0063), in the same transaction and under the same rules as the password
 * path, then signs the person in here, which the password path leaves to them.
 */
async function acceptInvitation(
  request: NextRequest,
  authHost: NonNullable<Awaited<ReturnType<typeof resolveAuthHost>>>,
  invitation: OAuthInvitation,
  identity: GoogleIdentity,
) {
  const accept = invitation.kind === 'employee' ? acceptEmployeeInvitationWithGoogle : acceptOwnerInvitationWithGoogle;
  const result = await accept(request, invitation.tokenHash, identity);
  if ('error' in result) return toInvitation(invitation, result.error === 'google_mismatch' ? 'mismatch' : 'invalid_invitation');

  // The invitation is spent from here on: whatever stops the session (a
  // platform admin never holds one on a tenant host, or a failure), sign-in is
  // the way on, not a return to an invitation that no longer works.
  try {
    const [account] = await db.select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin })
      .from(user).where(eq(user.id, result.userId));
    if (!account || !await authorizeIdentity(account, authHost)) return redirect('/login');
    return await signIn(account.id, null);
  } catch {
    return redirect('/login');
  }
}

async function bounceTarget(config: GoogleConfig, label: string): Promise<string | null> {
  // Re-classify the host this label would build: that rejects a reserved label
  // and anything that is not exactly one label left of the root (ADR 0004).
  if (hostLabel(`${label}.${config.rootDomain}`, config.rootDomain) !== label) return null;
  if (label !== CALLBACK_LABEL && !await resolveBusinessId(label)) return null;

  return hostOrigin(label, config.rootDomain);
}

/**
 * Matches the Google identity to an account that already exists (§2.4). Never
 * creates a user, never changes an email: the `sub` link is claimed only while
 * the account carrying that verified address has no other Google account on it,
 * which also makes two simultaneous first logins settle on one row. When more
 * than one stored address is the same Gmail mailbox, none of them is claimed.
 */
async function matchAccount({ sub, email }: GoogleIdentity) {
  const columns = { id: user.id, email: user.email, isPlatformAdmin: user.isPlatformAdmin };

  const [linked] = await db.select(columns).from(user).where(eq(user.googleSub, sub)).limit(1);
  if (linked) return linked;

  // The ambiguity count runs in the claim's own statement, on the same snapshot.
  const other = alias(user, 'other');
  const [claimed] = await db
    .update(user)
    .set({ googleSub: sub, updatedAt: new Date() })
    .where(and(
      sameMailbox(user.email, email),
      isNull(user.googleSub),
      sql`(${db.select({ n: count() }).from(other).where(sameMailbox(other.email, email))}) = 1`,
    ))
    .returning(columns);
  return claimed ?? null;
}

export async function GET(request: NextRequest) {
  const config = googleConfig();
  if (!config) return authJson({ error: 'google_not_configured' }, 503);

  // Known once the cookie is read: from then on every failure returns to the
  // invitation rather than to the sign-in page.
  let invitation: OAuthInvitation | undefined;
  const fail = (error: 'failed' | 'unverified_email') => invitation ? toInvitation(invitation, error) : toLogin(error);
  try {
    const parameters = request.nextUrl.searchParams;
    // An unsigned state is not one we issued: it can name no host to return to
    // and can match no cookie, so it stops here before any lookup or exchange.
    const state = readState(config, parameters.get('state'));
    if (!state) return authJson({ error: 'invalid_state' }, 400);

    if (state.label !== hostLabel(request.headers.get('host'), config.rootDomain)) {
      const target = await bounceTarget(config, state.label);
      if (!target) return authJson({ error: 'not_found' }, 404);

      const forwarded = new URL(CALLBACK_PATH, target);
      for (const key of ['code', 'state', 'error']) {
        const value = parameters.get(key);
        if (value) forwarded.searchParams.set(key, value);
      }
      // No cookie is set or cleared here: this host never held the login.
      return redirect(forwarded.toString(), false);
    }

    const cookie = readOAuthCookie(request.cookies.get(oauthCookieName())?.value);
    if (!cookie || !stateMatchesCookie(cookie.state, parameters.get('state'))) return toLogin('failed');
    invitation = cookie.invitation;

    const code = parameters.get('code') ?? '';
    if (!code || code.length > 2048) return fail('failed');

    const authHost = await resolveAuthHost(request);
    if (!authHost) return authJson({ error: 'not_found' }, 404);

    const result = readIdentity(await exchangeCode(config, code, cookie.codeVerifier), cookie.nonce, config);
    if ('error' in result) return fail(result.error === 'unverified_email' ? 'unverified_email' : 'failed');
    if (invitation) return await acceptInvitation(request, authHost, invitation, result.identity);

    // One message for "no such account" and "no access to this workspace": the
    // sign-in page must not say which of the two it was, or whether the address
    // belongs to anyone at all.
    const account = await matchAccount(result.identity);
    if (!account) return toLogin('no_account');
    if (!await authorizeIdentity(account, authHost)) return toLogin('no_account');

    return await signIn(account.id, readReturnCookie(request));
  } catch {
    return fail('failed');
  }
}
