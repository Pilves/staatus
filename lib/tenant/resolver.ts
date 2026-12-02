import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { business } from '@/db/schema';

/**
 * Node-only. Resolves a tenant subdomain to a business_id, cached in-process.
 *
 * This cannot live in middleware: `middleware.ts` runs on the Edge runtime,
 * which has no `pg`/`net`/`tls`. Middleware parses the host and forwards the
 * subdomain; the Node layer (RSC layouts, route handlers) does the lookup here.
 *
 * @see parseHost in ./host for the Edge-safe half.
 */

const TTL_MS = 60_000;

type CacheEntry = { businessId: string; expiresAt: number };

// Module-level state, shared for the life of the process. Correct for the
// single-container deployment (AGENTS.md): one Node process, one Map.
// ponytail: per-process cache; multi-instance goes stale up to 60s — move to
// Redis when more than one container runs.
const cache = new Map<string, CacheEntry>();

/** Drops a tenant from the cache. Call when a business's subdomain changes. */
export function invalidateSubdomain(subdomain: string): void {
  cache.delete(subdomain.toLowerCase());
}

export async function resolveBusinessId(
  subdomain: string,
): Promise<string | null> {
  const key = subdomain.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.businessId;
  if (hit) cache.delete(key);

  // `business` carries no RLS, so this reads directly — no tenant context
  // exists yet at resolution time (the project documentation §2.3).
  const rows = await db
    .select({ id: business.id })
    .from(business)
    .where(eq(business.subdomain, key))
    .limit(1);

  const businessId = rows[0]?.id ?? null;
  // Cache hits only. Caching misses would let random-subdomain traffic grow the
  // Map without bound.
  if (businessId) cache.set(key, { businessId, expiresAt: Date.now() + TTL_MS });
  return businessId;
}
