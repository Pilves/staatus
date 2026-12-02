import { randomBytes } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import type { Tx } from '../../db/tx';
import { agentGrant, agentToken } from '../../db/schema';
import { uuidPattern } from '../people/input';
import { hashToken } from './session';

// Employees' own AI agents (ADR 0069). A grant is one app an employee
// connected; it holds short-lived access tokens and longer refresh tokens,
// stored only as SHA-256 digests. `olek_agent_` keeps these apart from the
// staff tokens of `api-token.ts`, so neither endpoint mistakes one for the other.

export type AgentScope = 'employee:read' | 'employee:write';

const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;

const TOKEN_PREFIX = 'olek_agent_';
const tokenPattern = /^olek_agent_[A-Za-z0-9_-]{43}$/;

export function isAgentToken(value: string): boolean {
  return tokenPattern.test(value);
}

const mint = () => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

export type IssuedTokens = { grantId: string; accessToken: string; refreshToken: string; expiresIn: number };

/** A fresh access and refresh token for a grant, inside the caller's transaction. */
export async function issueTokenPair(tx: Tx, businessId: string, grantId: string): Promise<IssuedTokens> {
  const accessToken = mint();
  const refreshToken = mint();
  const now = Date.now();
  await tx.insert(agentToken).values([
    { businessId, grantId, kind: 'access', tokenHash: hashToken(accessToken), expiresAt: new Date(now + ACCESS_TOKEN_SECONDS * 1000) },
    { businessId, grantId, kind: 'refresh', tokenHash: hashToken(refreshToken), expiresAt: new Date(now + REFRESH_TOKEN_SECONDS * 1000) },
  ]);
  return { grantId, accessToken, refreshToken, expiresIn: ACCESS_TOKEN_SECONDS };
}

/**
 * Connects an app to the employee's own account in this business and issues
 * its first pair of tokens, inside the caller's transaction. The plain tokens
 * are returned once; only digests survive. The caller has already proved who
 * the person is and that they consented.
 */
export async function insertAgentGrant(
  tx: Tx,
  holder: { businessId: string; userId: string },
  grant: { clientId?: string; clientName: string; scopes: readonly AgentScope[] },
): Promise<IssuedTokens> {
  const [row] = await tx.insert(agentGrant).values({
    businessId: holder.businessId,
    userId: holder.userId,
    clientId: grant.clientId ?? null,
    clientName: grant.clientName.trim().slice(0, 200) || 'AI app',
    scopes: [...new Set(grant.scopes)],
  }).returning({ id: agentGrant.id });
  return issueTokenPair(tx, holder.businessId, row.id);
}

/** `insertAgentGrant` in a transaction of its own. */
export function createAgentGrant(
  holder: { businessId: string; userId: string },
  grant: { clientId?: string; clientName: string; scopes: readonly AgentScope[] },
): Promise<IssuedTokens> {
  return withTenantContext(holder.businessId, (tx) => insertAgentGrant(tx, holder, grant));
}

/**
 * The live grant behind an access token, or null. Looked up under the tenant
 * the host resolved to, so another business's token is simply absent. An
 * expired token or a revoked grant never matches. `last_used_at` is refreshed
 * at most once a minute, so a busy agent does not turn every read into a write.
 */
export async function resolveAgentToken(
  businessId: string,
  token: string,
): Promise<{ grantId: string; userId: string; scopes: AgentScope[] } | null> {
  if (!isAgentToken(token)) return null;
  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx
      .select({ grantId: agentGrant.id, userId: agentGrant.userId, scopes: agentGrant.scopes, lastUsedAt: agentGrant.lastUsedAt })
      .from(agentToken)
      .innerJoin(agentGrant, and(eq(agentGrant.id, agentToken.grantId), eq(agentGrant.businessId, agentToken.businessId)))
      .where(and(
        eq(agentToken.tokenHash, hashToken(token)),
        eq(agentToken.businessId, businessId),
        eq(agentToken.kind, 'access'),
        gt(agentToken.expiresAt, sql`now()`),
        isNull(agentGrant.revokedAt),
      ));
    if (!row) return null;
    const minuteAgo = new Date(Date.now() - 60_000);
    if (!row.lastUsedAt || row.lastUsedAt < minuteAgo) {
      await tx.update(agentGrant).set({ lastUsedAt: new Date() })
        .where(and(eq(agentGrant.id, row.grantId), eq(agentGrant.businessId, businessId),
          or(isNull(agentGrant.lastUsedAt), lt(agentGrant.lastUsedAt, minuteAgo))));
    }
    return { grantId: row.grantId, userId: row.userId, scopes: row.scopes as AgentScope[] };
  });
}

/**
 * Revokes one of the person's own grants. Revocation is a timestamp, so the
 * row keeps saying what was connected; its tokens are deleted, being of no
 * further use. Idempotent; another person's grant is `not_found`.
 */
export async function revokeAgentGrant(
  holder: { businessId: string; userId: string },
  grantId: string,
): Promise<{ ok: true } | { error: 'not_found' }> {
  if (!uuidPattern.test(grantId)) return { error: 'not_found' };
  return withTenantContext(holder.businessId, async (tx) => {
    const [row] = await tx.update(agentGrant)
      .set({ revokedAt: sql`coalesce(${agentGrant.revokedAt}, now())` })
      .where(and(eq(agentGrant.id, grantId), eq(agentGrant.businessId, holder.businessId), eq(agentGrant.userId, holder.userId)))
      .returning({ id: agentGrant.id });
    if (!row) return { error: 'not_found' as const };
    await revokeGrantInTx(tx, holder.businessId, grantId);
    return { ok: true as const };
  });
}

/** Revokes a grant whoever holds it, inside the caller's transaction: a reused code or refresh token. */
export async function revokeGrantInTx(tx: Tx, businessId: string, grantId: string): Promise<void> {
  await tx.update(agentGrant)
    .set({ revokedAt: sql`coalesce(${agentGrant.revokedAt}, now())` })
    .where(and(eq(agentGrant.id, grantId), eq(agentGrant.businessId, businessId)));
  await tx.delete(agentToken).where(and(eq(agentToken.grantId, grantId), eq(agentToken.businessId, businessId)));
}

export type AgentGrantSummary = { id: string; clientName: string; scopes: AgentScope[]; createdAt: string; lastUsedAt: string | null };

/** The person's connected apps in this business, newest first; revoked ones are gone from their point of view. */
export async function listAgentGrants(holder: { businessId: string; userId: string }): Promise<AgentGrantSummary[]> {
  const rows = await withTenantContext(holder.businessId, (tx) => tx
    .select({ id: agentGrant.id, clientName: agentGrant.clientName, scopes: agentGrant.scopes, createdAt: agentGrant.createdAt, lastUsedAt: agentGrant.lastUsedAt })
    .from(agentGrant)
    .where(and(eq(agentGrant.businessId, holder.businessId), eq(agentGrant.userId, holder.userId), isNull(agentGrant.revokedAt)))
    .orderBy(desc(agentGrant.createdAt), desc(agentGrant.id)));
  return rows.map((row) => ({
    ...row, scopes: row.scopes as AgentScope[], createdAt: row.createdAt.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  }));
}

/**
 * Revokes every grant a login holds in one business, inside the caller's
 * transaction: Disconnect all, and erasure (ADR 0027), which must not leave a
 * connected app acting for a person who is no longer there.
 */
export async function revokeGrantsOfUser(tx: Tx, businessId: string, userId: string): Promise<void> {
  const revoked = await tx.update(agentGrant)
    .set({ revokedAt: sql`coalesce(${agentGrant.revokedAt}, now())` })
    .where(and(eq(agentGrant.businessId, businessId), eq(agentGrant.userId, userId)))
    .returning({ id: agentGrant.id });
  if (revoked.length > 0) {
    await tx.delete(agentToken).where(and(eq(agentToken.businessId, businessId), inArray(agentToken.grantId, revoked.map((row) => row.id))));
  }
}
