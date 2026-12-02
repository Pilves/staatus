import { moduleAvailable } from '@/lib/modules/availability';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { apiToken } from '../../db/schema';
import { uuidPattern } from '../people/input';
import { apiTokenScopes, type ApiScope } from './api-token-scopes';
import { hashToken } from './session';

// Scoped API tokens (ADR 0029). The credential itself is
// `olek_` + 32 random bytes base64url; only its SHA-256 digest is stored, so
// a database read cannot recover a token, and the eight-character prefix is
// what the Settings list shows so a person can tell tokens apart.

export { apiTokenLifetimes, apiTokenScopes, type ApiScope } from './api-token-scopes';

export type ApiTokenSummary = {
  id: string;
  name: string;
  /** The characters after `olek_`, for display only. */
  prefix: string;
  scopes: ApiScope[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  /** Derived at read time so a list never has to consult the clock. */
  status: 'active' | 'revoked' | 'expired';
};

export type ApiTokenError = 'invalid_request' | 'invalid_id' | 'not_found';

const TOKEN_PREFIX = 'olek_';
const tokenPattern = /^olek_[A-Za-z0-9_-]{43}$/;

export const apiTokenInput = z.object({
  name: z.string().max(100).transform((value) => value.trim()).refine((value) => value.length > 0 && !value.includes('\0')),
  scopes: z.array(z.enum(apiTokenScopes)).min(1).transform((scopes) => [...new Set(scopes)]),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]),
}).strict();

const columns = {
  id: apiToken.id, name: apiToken.name, prefix: apiToken.tokenPrefix, scopes: apiToken.scopes,
  expiresAt: apiToken.expiresAt, lastUsedAt: apiToken.lastUsedAt, revokedAt: apiToken.revokedAt, createdAt: apiToken.createdAt,
};

function summary(row: {
  id: string; name: string; prefix: string; scopes: string[];
  expiresAt: Date | null; lastUsedAt: Date | null; revokedAt: Date | null; createdAt: Date;
}): ApiTokenSummary {
  return {
    ...row,
    scopes: row.scopes as ApiScope[],
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    status: row.revokedAt ? 'revoked' : row.expiresAt && row.expiresAt.getTime() <= Date.now() ? 'expired' : 'active',
  };
}

/** Whether a string has the shape of a token at all, so a stray header never reaches the database. */
export function isApiToken(value: string): boolean {
  return tokenPattern.test(value);
}

/**
 * Mints a token for the caller's own identity in this business. The plain
 * token is returned exactly once; nothing but its digest survives the call.
 */
export async function createApiToken(
  issuer: { businessId: string; userId: string },
  input: unknown,
): Promise<{ token: string; record: ApiTokenSummary } | { error: ApiTokenError }> {
  const parsed = apiTokenInput.safeParse(input);
  if (!parsed.success || (!moduleAvailable('tasks') && parsed.data.scopes.some(scope => scope.startsWith('tasks:')))) return { error: 'invalid_request' };
  const secret = randomBytes(32).toString('base64url');
  const token = `${TOKEN_PREFIX}${secret}`;
  const expiresAt = parsed.data.expiresInDays === null
    ? null
    : new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000);

  const [row] = await withTenantContext(issuer.businessId, (tx) => tx
    .insert(apiToken)
    .values({
      businessId: issuer.businessId,
      userId: issuer.userId,
      name: parsed.data.name,
      tokenPrefix: secret.slice(0, 8),
      tokenHash: hashToken(token),
      scopes: parsed.data.scopes,
      expiresAt,
    })
    .returning(columns));
  return { token, record: summary(row) };
}

/** Every token of the business, newest first, revoked ones included so the list explains its history. */
export async function listApiTokens(businessId: string): Promise<ApiTokenSummary[]> {
  const rows = await withTenantContext(businessId, (tx) => tx
    .select(columns)
    .from(apiToken)
    .where(eq(apiToken.businessId, businessId))
    .orderBy(desc(apiToken.createdAt), desc(apiToken.id)));
  return rows.map(summary);
}

/** Revocation is a timestamp, never a delete: the row keeps saying what the token was. Idempotent. */
export async function revokeApiToken(
  businessId: string,
  tokenId: string,
): Promise<{ record: ApiTokenSummary } | { error: ApiTokenError }> {
  if (!uuidPattern.test(tokenId)) return { error: 'invalid_id' };
  const [row] = await withTenantContext(businessId, (tx) => tx
    .update(apiToken)
    .set({ revokedAt: sql`coalesce(${apiToken.revokedAt}, now())` })
    .where(and(eq(apiToken.id, tokenId), eq(apiToken.businessId, businessId)))
    .returning(columns));
  return row ? { record: summary(row) } : { error: 'not_found' };
}

/**
 * The live token behind a bearer string, or null. Looked up under the tenant
 * the host resolved to, so a token of another business is simply absent —
 * RLS and the explicit predicate agree. Revoked and expired rows never match.
 * `last_used_at` is refreshed at most once a minute: a busy agent must not
 * turn every read into a write.
 */
export async function resolveApiToken(
  businessId: string,
  token: string,
): Promise<{ id: string; userId: string; scopes: ApiScope[] } | null> {
  if (!isApiToken(token)) return null;
  const digest = hashToken(token);
  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx
      .select({ id: apiToken.id, userId: apiToken.userId, scopes: apiToken.scopes, lastUsedAt: apiToken.lastUsedAt })
      .from(apiToken)
      .where(and(
        eq(apiToken.tokenHash, digest),
        eq(apiToken.businessId, businessId),
        isNull(apiToken.revokedAt),
        or(isNull(apiToken.expiresAt), sql`${apiToken.expiresAt} > now()`),
      ));
    if (!row) return null;
    if (!row.lastUsedAt || row.lastUsedAt.getTime() < Date.now() - 60_000) {
      await tx.update(apiToken).set({ lastUsedAt: new Date() })
        .where(and(eq(apiToken.id, row.id), eq(apiToken.businessId, businessId),
          or(isNull(apiToken.lastUsedAt), lt(apiToken.lastUsedAt, new Date(Date.now() - 60_000)))));
    }
    return { id: row.id, userId: row.userId, scopes: row.scopes as ApiScope[] };
  });
}
