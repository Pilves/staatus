import { createSign } from 'node:crypto';
import { z } from 'zod';
import { calendarOAuthConfig } from './oauth';

/**
 * Service-account authentication for Google Calendar
 * (the project documentation §3.5).
 *
 * No SDK: the whole surface this module needs is one token POST and three
 * event calls, so the assertion is signed with `node:crypto` and sent with
 * `fetch` (ADR 0011). Legacy locations grant the service account editor access. Newly connected
 * tenants use owner OAuth via `oauth.ts` and the scheduling connection resolver.
 *
 * The private key is a bearer credential. Every throw below carries a fixed
 * code and nothing else, because a failed job's error is persisted in
 * `pgboss.job` and read by whoever debugs the queue.
 */
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
/** Sharing only, for the employee reader grants (`acl.ts`); sync never asks for it. */
export const ACL_SCOPE = 'https://www.googleapis.com/auth/calendar.acls';
const ASSERTION_LIFETIME_SECONDS = 3600;
const TOKEN_TIMEOUT_MS = 10_000;

const tokenResponse = z.object({ access_token: z.string().min(1) });

/**
 * Whether Google Calendar is set up at all. Absent credentials are a
 * deployment that does not use the integration, not a fault: the sync job
 * skips and the owner route answers 503, and nothing else degrades.
 */
export function isCalendarConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CALENDAR_CLIENT_EMAIL && process.env.GOOGLE_CALENDAR_PRIVATE_KEY) || calendarOAuthConfig() !== null;
}

function credentials(): { clientEmail: string; privateKey: string } {
  const clientEmail = process.env.GOOGLE_CALENDAR_CLIENT_EMAIL;
  const privateKey = process.env.GOOGLE_CALENDAR_PRIVATE_KEY;
  if (!clientEmail || !privateKey) throw new Error('calendar_not_configured');
  // A PEM survives an environment variable on one line, so restore the
  // newlines OpenSSL needs before handing the key over.
  return { clientEmail, privateKey: privateKey.replace(/\\n/g, '\n') };
}

const b64url = (value: string): string => Buffer.from(value).toString('base64url');

/** The RS256 assertion for Google's JWT bearer grant. */
export function signServiceAccountAssertion(issuedAt = Math.floor(Date.now() / 1000), scope = SCOPE): string {
  const { clientEmail, privateKey } = credentials();
  const signingInput = [
    b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    b64url(JSON.stringify({
      iss: clientEmail,
      scope,
      aud: TOKEN_ENDPOINT,
      iat: issuedAt,
      exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
    })),
  ].join('.');
  try {
    const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKey);
    return `${signingInput}.${signature.toString('base64url')}`;
  } catch {
    // An unusable key is configuration, not a transient failure — and its
    // OpenSSL error quotes the key material.
    throw new Error('calendar_not_configured');
  }
}

/**
 * Exchanges the assertion for an access token. One token per sync run: the run
 * is the only caller, so a cached token would be process state to invalidate
 * for no gain.
 */
export async function getAccessToken(scope = SCOPE): Promise<string> {
  const assertion = signServiceAccountAssertion(undefined, scope);
  let response: Response;
  try {
    response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch {
    throw new Error('calendar_token_failed');
  }
  if (!response.ok) throw new Error('calendar_token_failed');
  const parsed = tokenResponse.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('calendar_token_failed');
  return parsed.data.access_token;
}
