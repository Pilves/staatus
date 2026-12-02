import { randomBytes } from 'node:crypto';
import { and, asc, eq, gt, lt, sql } from 'drizzle-orm';
import { db, withTenantContext } from '../../db/client';
import type { Tx } from '../../db/tx';
import { business, membership, workplaceHandoff } from '../../db/schema';
import { createSession, hashToken, isValidToken, lockBrowserSession } from './session';

/**
 * Moving between the businesses one person belongs to (ADR 0005).
 *
 * The session cookie is host-only, so each tenant host needs a session of its
 * own. The source host mints a single-use handoff token for the target; the
 * target trades it for a session. The token lives 60 seconds and cascades away
 * with the source session or the membership (migration `0036`).
 */

const HANDOFF_TTL_MS = 60_000;

export type Workplace = { businessId: string; name: string; subdomain: string };

/**
 * Every business `userId` has a membership in. `membership` is tenant-scoped,
 * so this is the one read that sets `app.current_user_id` instead of a business:
 * the `membership_self_read` policy then shows this user's rows and no one
 * else's. Its transaction (or savepoint) runs only this read. When joining
 * a parent, restore its previous user scope before releasing the savepoint.
 */
export async function listWorkplaces(userId: string, parent?: Tx): Promise<Workplace[]> {
  return (parent ?? db).transaction(async (tx) => {
    const previous = parent && await tx.execute<{ scope: string | null }>(sql`select current_setting('app.current_user_id', true) as scope`);
    await tx.execute(sql`select set_config('app.current_user_id', ${userId}, true)`);
    const rows = await tx
      .select({ businessId: business.id, name: business.name, subdomain: business.subdomain })
      .from(membership)
      .innerJoin(business, eq(business.id, membership.businessId))
      .where(eq(membership.userId, userId))
      .orderBy(asc(business.name));
    if (previous) await tx.execute(sql`select set_config('app.current_user_id', ${previous.rows[0].scope ?? ''}, true)`);
    return rows;
  });
}

/**
 * A handoff token for `businessId`, or null when the user is not a member
 * there. Written under the target's tenant context; expired rows for that
 * business are swept on the way in.
 */
export async function createHandoff(
  sessionToken: string,
  userId: string,
  businessId: string,
): Promise<string | null> {
  const token = randomBytes(32).toString('base64url');
  const created = await withTenantContext(businessId, async (tx) => {
    await tx.delete(workplaceHandoff).where(lt(workplaceHandoff.expiresAt, new Date()));
    const [member] = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(and(eq(membership.userId, userId), eq(membership.businessId, businessId)))
      .limit(1);
    if (!member) return false;

    await tx.insert(workplaceHandoff).values({
      tokenHash: hashToken(token),
      businessId,
      userId,
      sessionTokenHash: hashToken(sessionToken),
      expiresAt: new Date(Date.now() + HANDOFF_TTL_MS),
    });
    return true;
  });
  return created ? token : null;
}

/**
 * Spends a handoff token on `businessId`'s host and opens a session there.
 * The delete is the single use: a second redeem, an expired token or a token
 * minted for another business (invisible under this tenant context) finds no
 * row and returns null.
 */
export async function redeemHandoff(token: string, businessId: string) {
  if (!isValidToken(token)) return null;

  return withTenantContext(businessId, async (tx) => {
    const key = eq(workplaceHandoff.tokenHash, hashToken(token));
    const [source] = await tx.select({ userId: workplaceHandoff.userId, session: workplaceHandoff.sessionTokenHash })
      .from(workplaceHandoff).where(key);
    if (!source || !await lockBrowserSession(tx, source.userId, source.session)) return null;
    const [spent] = await tx.delete(workplaceHandoff)
      .where(and(key, gt(workplaceHandoff.expiresAt, sql`clock_timestamp()`)))
      .returning({ userId: workplaceHandoff.userId });
    return spent ? createSession(spent.userId, tx) : null;
  });
}
