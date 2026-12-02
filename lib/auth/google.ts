import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { parseHost } from '../tenant/host';

/**
 * Google OpenID Connect sign-in (the project documentation §2.4,
 * the project documentation §3.6).
 *
 * `fetch` and `node:crypto` only: the flow is one authorization redirect and
 * one token POST, and a client library would earn nothing over that.
 *
 * **The ID token's signature is not checked.** It is read from the body of our
 * own TLS request to Google's token endpoint, authenticated with the client
 * secret, which is exactly the case OpenID Connect Core §3.1.3.7 allows to
 * substitute TLS server validation for signature validation. The claims that
 * carry the security of the flow — `iss`, `aud`, `exp`, `nonce` and
 * `email_verified` — are all checked in `readIdentity`. If an ID token ever
 * reaches this code through the browser (an implicit or hybrid response type),
 * that reasoning stops holding and JWKS verification becomes mandatory.
 *
 * The client secret is a bearer credential: it appears only in the token
 * request body, and every failure here throws a fixed code so no message,
 * log line or job failure can quote it back.
 */

const AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const TOKEN_TIMEOUT_MS = 10_000;
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_SECONDS = 60;
const STATE_TTL_SECONDS = 600;

/**
 * Google refuses wildcards in a redirect URI, so one fixed host is registered
 * for the whole platform and every tenant login comes back through it. `admin`
 * is that host: it is a reserved label no tenant can ever claim, it already
 * serves auth, and the apex is the public marketing site.
 */
export const CALLBACK_LABEL = 'admin';
export const CALLBACK_PATH = '/api/auth/google/callback';

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  rootDomain: string;
  redirectUri: string;
};

/** Scheme for platform hosts; mirrors `isSameOrigin`, which accepts http outside production. */
export function hostOrigin(label: string, rootDomain: string): string {
  return `${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${label}.${rootDomain}`;
}

/** Null when Google SSO is not configured — the button hides and the routes answer 503. */
export function googleConfig(): GoogleConfig | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID ?? '';
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '';
  const rootDomain = (process.env.APP_ROOT_DOMAIN ?? '').trim().toLowerCase();
  if (!clientId || !clientSecret || !rootDomain) return null;

  return {
    clientId,
    clientSecret,
    rootDomain,
    redirectUri: `${hostOrigin(CALLBACK_LABEL, rootDomain)}${CALLBACK_PATH}`,
  };
}

export function isGoogleSignInConfigured(): boolean {
  return googleConfig() !== null;
}

/**
 * The platform host label a session can be issued for, or null for anything
 * else. Reserved labels and multi-label hosts are `parseHost`'s job (ADR 0004),
 * so both halves of the flow classify a host the same way.
 */
export function hostLabel(host: string | null, rootDomain: string): string | null {
  const parsed = parseHost(host, rootDomain);
  if (parsed.kind === 'admin') return CALLBACK_LABEL;
  return parsed.kind === 'tenant' ? parsed.subdomain : null;
}

// --- State: which host this login started on -------------------------------

const RANDOM = /^[A-Za-z0-9_-]{43}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function sign(config: GoogleConfig, random: string, label: string): string {
  return createHmac('sha256', config.clientSecret).update(`${random}.${label}`).digest('base64url').slice(0, 22);
}

function equals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * `state` is `<random>.<host label>.<signature>`. The label rides along so the
 * fixed callback host knows where to send the browser back to; it is signed so
 * that host can trust it came from us before it redirects anywhere, and the
 * random half is still compared against the cookie on the finishing host, which
 * is what actually binds the callback to this browser's login attempt.
 *
 * The client secret doubles as the HMAC key: it is already required for this
 * flow and already server-only, so signing needs no second secret to rotate.
 */
export function createState(config: GoogleConfig, label: string): string {
  const random = randomBytes(32).toString('base64url');
  return `${random}.${label}.${sign(config, random, label)}`;
}

export function readState(config: GoogleConfig, state: string | null): { random: string; label: string } | null {
  const parts = (state ?? '').split('.');
  if (parts.length !== 3) return null;

  const [random, label, signature] = parts;
  if (!RANDOM.test(random) || !LABEL.test(label)) return null;
  if (!equals(sign(config, random, label), signature)) return null;

  return { random, label };
}

// --- Authorization request -------------------------------------------------

export type StartParameters = {
  authorizationUrl: string;
  state: string;
  nonce: string;
  codeVerifier: string;
};

export function startParameters(config: GoogleConfig, label: string): StartParameters {
  const state = createState(config, label);
  const nonce = randomBytes(32).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');

  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    // Nothing here needs a name or a picture; the email is the whole match key.
    scope: 'openid email',
    state,
    nonce,
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  return { authorizationUrl: url.toString(), state, nonce, codeVerifier };
}

// --- The short-lived cookie holding state, nonce and PKCE verifier ----------

const COOKIE_SEPARATOR = '~';

export function oauthCookieName(): string {
  return process.env.NODE_ENV === 'production' ? '__Host-olek_google_oauth' : 'olek_google_oauth';
}

/** An empty value clears the cookie: the callback consumes it exactly once. */
export function setOAuthCookie(response: NextResponse, value: string): void {
  response.cookies.set(oauthCookieName(), value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    // Lax, not strict: the callback arrives as a cross-site redirect from
    // Google, and a strict cookie would not be sent with it.
    sameSite: 'lax',
    path: '/',
    maxAge: value ? STATE_TTL_SECONDS : 0,
  });
}

function returnCookieName(): string {
  return process.env.NODE_ENV === 'production' ? '__Host-olek_google_return' : 'olek_google_return';
}

/**
 * Where a Google sign-in returns to when it is not the workspace: only the AI
 * app consent screen asks (ADR 0069). Its own cookie, host-only and httpOnly
 * like the state cookie, so the state cookie's format is untouched; an empty
 * value clears it.
 */
export function setReturnCookie(response: NextResponse, path: string): void {
  response.cookies.set(returnCookieName(), path, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
    maxAge: path ? STATE_TTL_SECONDS : 0,
  });
}

export function readReturnCookie(request: NextRequest): string | null {
  return consentReturnPath(request.cookies.get(returnCookieName())?.value);
}

/** The only path sign-in returns to besides the workspace, so it can never be turned into a redirector. */
export function consentReturnPath(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('/oauth/authorize?') ? value : null;
}

/**
 * The invitation a Google sign-in accepts (ADR 0063), as the digest the
 * invitation row stores. It rides in this cookie, never in `state`: `state`
 * travels through Google and the relay URL, while the cookie stays httpOnly on
 * the invited host, where the accepting callback reads it. Only the digest, so
 * the cookie cannot be spent on the password path.
 */
export type OAuthInvitation = { kind: 'owner' | 'employee'; tokenHash: string };
const TOKEN_HASH = /^[0-9a-f]{64}$/;

export function packOAuthCookie({ state, nonce, codeVerifier }: StartParameters, invitation?: OAuthInvitation): string {
  return [state, nonce, codeVerifier, ...(invitation ? [invitation.kind, invitation.tokenHash] : [])].join(COOKIE_SEPARATOR);
}

export function readOAuthCookie(value: string | undefined):
  { state: string; nonce: string; codeVerifier: string; invitation?: OAuthInvitation } | null {
  const parts = (value ?? '').split(COOKIE_SEPARATOR);
  const [state, nonce, codeVerifier, kind, tokenHash] = parts;
  if (!state || !nonce || !codeVerifier) return null;
  if (parts.length === 3) return { state, nonce, codeVerifier };
  if (parts.length !== 5 || (kind !== 'owner' && kind !== 'employee') || !TOKEN_HASH.test(tokenHash)) return null;
  return { state, nonce, codeVerifier, invitation: { kind, tokenHash } };
}

export function stateMatchesCookie(cookieState: string, received: string | null): boolean {
  return Boolean(received) && equals(cookieState, received!);
}

// --- Token exchange --------------------------------------------------------

const tokenResponseSchema = z.object({ id_token: z.string().min(1).max(8192) });

export async function exchangeCode(config: GoogleConfig, code: string, codeVerifier: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    // Never re-raise the cause: an undici error quotes the request it failed on.
    throw new Error('google_exchange_failed');
  }
  if (!response.ok) throw new Error('google_exchange_failed');

  const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('google_exchange_failed');
  return parsed.data.id_token;
}

// --- ID token claims -------------------------------------------------------

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  sub: z.string().min(1).max(255),
  exp: z.number(),
  iat: z.number(),
  nonce: z.string().min(1),
  email: z.string().trim().toLowerCase().email().max(320),
  // Google sends a boolean; some clients have seen the string form.
  email_verified: z.union([z.boolean(), z.literal('true'), z.literal('false')]).optional(),
});

export type GoogleIdentity = { sub: string; email: string };

export function readIdentity(
  idToken: string,
  expectedNonce: string,
  config: GoogleConfig,
  now: number = Date.now(),
): { identity: GoogleIdentity } | { error: 'failed' | 'unverified_email' } {
  const segments = idToken.split('.');
  if (segments.length !== 3) return { error: 'failed' };

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
  } catch {
    return { error: 'failed' };
  }

  const parsed = claimsSchema.safeParse(payload);
  if (!parsed.success) return { error: 'failed' };
  const claims = parsed.data;

  const seconds = Math.floor(now / 1000);
  if (!ISSUERS.has(claims.iss)) return { error: 'failed' };
  if (claims.aud !== config.clientId) return { error: 'failed' };
  if (claims.exp <= seconds || claims.iat > seconds + CLOCK_SKEW_SECONDS) return { error: 'failed' };
  if (claims.nonce !== expectedNonce) return { error: 'failed' };

  // An unverified address proves nothing about who owns it, so it must never
  // match an account. Distinct from 'failed' only to say so on the login page.
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    return { error: 'unverified_email' };
  }

  return { identity: { sub: claims.sub, email: claims.email } };
}
