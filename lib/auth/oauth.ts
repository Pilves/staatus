import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { agentAuthorizationCode, agentClient, agentGrant, agentToken } from '../../db/schema';
import { uuidPattern } from '../people/input';
import { insertAgentGrant, isAgentToken, issueTokenPair, revokeGrantInTx, type AgentScope, type IssuedTokens } from './agent-token';
import { hashToken, lockBrowserSession } from './session';

/**
 * OAuth 2.1 for employees' own AI agents (ADR 0069): the tenant host
 * is the authorization server for its own `/api/mcp/me`. Public clients only
 * (no secrets; RFC 7591 registration), the authorization-code grant with PKCE
 * S256 and nothing else, single-use ten-minute codes, and refresh tokens that
 * rotate on every use — presenting a used one revokes the whole grant, since
 * only a stolen copy can be presented twice (OAuth 2.1 §4.3.1).
 */

export const OAUTH_SCOPES: readonly AgentScope[] = ['employee:read', 'employee:write'];
const CODE_SECONDS = 10 * 60;

export type OAuthError = { error: string; error_description?: string };

/** The URLs of one tenant host, as every metadata document and check names them. */
export function oauthUrls(host: string) {
  const issuer = `https://${host}`;
  return {
    issuer,
    resource: `${issuer}/api/mcp/me`,
    resourceMetadata: `${issuer}/.well-known/oauth-protected-resource/api/mcp/me`,
    authorize: `${issuer}/oauth/authorize`,
    token: `${issuer}/api/oauth/token`,
    register: `${issuer}/api/oauth/register`,
  };
}

/**
 * Where the Staatus phone app receives its code: a private-use scheme named
 * after the app's own identifier (RFC 8252 §7.1), which iOS and Android hand
 * back to the app from the system browser. Another app can claim the same
 * scheme, which is why the code is useless without the PKCE verifier.
 */
export const MOBILE_APP_REDIRECT_URI = 'work.staatus.app:/oauth';

/**
 * A redirect URI a code may be sent to: https anywhere, http on the
 * loopback interface for desktop clients (RFC 8252 §7.3), or the phone app's
 * own. No fragment, no credentials in the URL, no other custom scheme.
 */
export function acceptableRedirectUri(value: string): boolean {
  if (value === MOBILE_APP_REDIRECT_URI) return true;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password || value.length > 2000) return false;
  if (url.protocol === 'https:') return url.hostname.length > 0;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

const registration = z.object({
  redirect_uris: z.array(z.string()).min(1).max(10),
  client_name: z.string().max(200).optional(),
}).passthrough();

/** RFC 7591 dynamic client registration for a public client. */
export async function registerClient(businessId: string, body: unknown) {
  const parsed = registration.safeParse(body);
  if (!parsed.success) return { error: 'invalid_client_metadata' } satisfies OAuthError;
  const { redirect_uris, client_name } = parsed.data;
  if (!redirect_uris.every(acceptableRedirectUri)) return { error: 'invalid_redirect_uri' } satisfies OAuthError;
  const clientName = client_name?.trim().replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'AI app';
  const [row] = await withTenantContext(businessId, (tx) => tx.insert(agentClient)
    .values({ businessId, clientName, redirectUris: [...new Set(redirect_uris)] })
    .returning({ id: agentClient.id, createdAt: agentClient.createdAt, redirectUris: agentClient.redirectUris }));
  return {
    client_id: row.id,
    client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
    client_name: clientName,
    redirect_uris: row.redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

async function findClient(businessId: string, clientId: string) {
  if (!uuidPattern.test(clientId)) return null;
  const [row] = await withTenantContext(businessId, (tx) => tx
    .select({ id: agentClient.id, name: agentClient.clientName, redirectUris: agentClient.redirectUris })
    .from(agentClient)
    .where(and(eq(agentClient.id, clientId), eq(agentClient.businessId, businessId))));
  return row ?? null;
}

export type AuthorizeRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scopes: AgentScope[];
};

/**
 * Checks an authorization request. Until the client and its redirect URI are
 * known good, a refusal is shown on the page (`redirect: false`), never sent
 * to the URI the request named; after that it goes back to the client.
 */
export async function checkAuthorizeRequest(
  businessId: string,
  host: string,
  params: Record<string, string | undefined>,
): Promise<{ request: AuthorizeRequest } | { refusal: OAuthError; redirect: false } | { refusal: OAuthError; redirect: string; state: string | null }> {
  const client = params.client_id ? await findClient(businessId, params.client_id) : null;
  if (!client) return { refusal: { error: 'invalid_client' }, redirect: false };
  const redirectUri = params.redirect_uri ?? '';
  if (!client.redirectUris.includes(redirectUri)) return { refusal: { error: 'invalid_redirect_uri' }, redirect: false };

  const state = params.state ?? null;
  const back = (error: string) => ({ refusal: { error }, redirect: redirectUri, state });
  if (params.response_type !== 'code') return back('unsupported_response_type');
  if (!params.code_challenge || !/^[A-Za-z0-9._~-]{43,128}$/.test(params.code_challenge) || params.code_challenge_method !== 'S256') {
    return back('invalid_request');
  }
  if (params.resource !== undefined && params.resource !== oauthUrls(host).resource) return back('invalid_target');
  const requested = params.scope ? params.scope.split(' ').filter(Boolean) : [...OAUTH_SCOPES];
  if (requested.length === 0 || !requested.every((scope) => (OAUTH_SCOPES as readonly string[]).includes(scope))) return back('invalid_scope');

  return {
    request: {
      clientId: client.id, clientName: client.name, redirectUri,
      codeChallenge: params.code_challenge, state, scopes: [...new Set(requested)] as AgentScope[],
    },
  };
}

/** Issues the code for a request the signed-in person approved. */
export async function issueAuthorizationCode(holder: { businessId: string; userId: string }, request: AuthorizeRequest, sessionToken: string): Promise<string | null> {
  return withTenantContext(holder.businessId, async tx => {
    if (!await lockBrowserSession(tx, holder.userId, hashToken(sessionToken))) return null;
    const code = `olek_code_${randomBytes(32).toString('base64url')}`;
    await tx.insert(agentAuthorizationCode).values({
      businessId: holder.businessId,
      clientId: request.clientId,
      userId: holder.userId,
      codeHash: hashToken(code),
      codeChallenge: request.codeChallenge,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
      expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
    });
    return code;
  });
}

/** The URL a decision is sent back to: the registered redirect URI with `code` or `error`, and `state`. */
export function redirectWith(redirectUri: string, values: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) if (value !== null) url.searchParams.set(key, value);
  return url.toString();
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

export type TokenResponse = {
  access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string;
};

const tokenResponse = (issued: IssuedTokens, scopes: readonly string[]): TokenResponse => ({
  access_token: issued.accessToken, token_type: 'Bearer', expires_in: issued.expiresIn,
  refresh_token: issued.refreshToken, scope: scopes.join(' '),
});

const invalidGrant = { error: 'invalid_grant' } as const;

/**
 * The token endpoint (RFC 6749 §4.1.3 and §6 as OAuth 2.1 narrows them). The
 * code or refresh grant is locked first, so two exchanges of one credential
 * are ordered and the second sees the first's mark.
 */
export async function exchangeToken(businessId: string, host: string, form: URLSearchParams): Promise<TokenResponse | OAuthError> {
  const clientId = form.get('client_id') ?? '';
  const resource = form.get('resource');
  if (resource !== null && resource !== oauthUrls(host).resource) return { error: 'invalid_target' };
  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') return exchangeCode(businessId, clientId, form);
  if (grantType === 'refresh_token') return refresh(businessId, clientId, form.get('refresh_token') ?? '');
  return { error: 'unsupported_grant_type' };
}

async function exchangeCode(businessId: string, clientId: string, form: URLSearchParams): Promise<TokenResponse | OAuthError> {
  const code = form.get('code') ?? '';
  if (!/^olek_code_[A-Za-z0-9_-]{43}$/.test(code)) return invalidGrant;
  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx.select().from(agentAuthorizationCode)
      .where(and(eq(agentAuthorizationCode.codeHash, hashToken(code)), eq(agentAuthorizationCode.businessId, businessId)))
      .for('update');
    if (!row) return invalidGrant;
    if (row.usedAt) {
      // A second exchange: revoke what the first one issued (OAuth 2.1 §4.1.3).
      if (row.grantId) await revokeGrantInTx(tx, businessId, row.grantId);
      return invalidGrant;
    }
    if (row.expiresAt.getTime() <= Date.now() || row.clientId !== clientId
      || row.redirectUri !== form.get('redirect_uri') || !pkceMatches(form.get('code_verifier') ?? '', row.codeChallenge)) {
      return invalidGrant;
    }
    const [client] = await tx.select({ name: agentClient.clientName }).from(agentClient)
      .where(and(eq(agentClient.id, row.clientId), eq(agentClient.businessId, businessId)));
    const issued = await insertAgentGrant(tx, { businessId, userId: row.userId }, {
      clientId: row.clientId, clientName: client?.name ?? 'AI app', scopes: row.scopes as AgentScope[],
    });
    await tx.update(agentAuthorizationCode).set({ usedAt: new Date(), grantId: issued.grantId })
      .where(and(eq(agentAuthorizationCode.id, row.id), eq(agentAuthorizationCode.businessId, businessId)));
    return tokenResponse(issued, row.scopes);
  });
}

async function refresh(businessId: string, clientId: string, token: string): Promise<TokenResponse | OAuthError> {
  if (!isAgentToken(token)) return invalidGrant;
  return withTenantContext(businessId, async (tx) => {
    const key = and(eq(agentToken.tokenHash, hashToken(token)), eq(agentToken.businessId, businessId), eq(agentToken.kind, 'refresh'));
    // Revocation and rotation both take the grant first. Re-read the token
    // afterwards so a waiting refresh observes any earlier use or deletion.
    const [grant] = await tx.select({ id: agentGrant.id, clientId: agentGrant.clientId, scopes: agentGrant.scopes, revokedAt: agentGrant.revokedAt })
      .from(agentToken).innerJoin(agentGrant, and(eq(agentGrant.id, agentToken.grantId), eq(agentGrant.businessId, businessId)))
      .where(key).for('update', { of: agentGrant });
    if (!grant || grant.revokedAt) return invalidGrant;
    const [row] = await tx.select({ id: agentToken.id, expiresAt: agentToken.expiresAt, usedAt: agentToken.usedAt })
      .from(agentToken).where(key);
    if (!row) return invalidGrant;
    if (row.usedAt) {
      await revokeGrantInTx(tx, businessId, grant.id);
      return invalidGrant;
    }
    if (row.expiresAt.getTime() <= Date.now() || grant.clientId !== clientId) return invalidGrant;
    await tx.update(agentToken).set({ usedAt: sql`now()` })
      .where(and(eq(agentToken.id, row.id), eq(agentToken.businessId, businessId)));
    return tokenResponse(await issueTokenPair(tx, businessId, grant.id), grant.scopes);
  });
}
