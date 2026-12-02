import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { business, membership, ownerEmailChange, user } from '../../db/schema';
import type { TenantTransaction } from '../jobs/enqueue';
import { hashToken } from './session';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Change = { businessId: string; userId: string; email: string; requestedByUserId: string };

/**
 * Why a stored change may no longer be mailed or applied (ADR 0052), or null.
 * Call after locking the subject's `user` row. The change dies when its
 * requester is no longer a platform admin or its subject no longer owns this
 * business; its address may have been taken since the request.
 */
export async function emailChangeRefusal(tx: TenantTransaction, change: Change) {
  const [requester] = await tx.select({ isPlatformAdmin: user.isPlatformAdmin }).from(user)
    .where(eq(user.id, change.requestedByUserId));
  // Shared, so a demotion waits for this transaction instead of slipping past it.
  const [member] = await tx.select({ role: membership.role }).from(membership)
    .where(and(eq(membership.businessId, change.businessId), eq(membership.userId, change.userId))).for('share');
  if (!requester?.isPlatformAdmin || member?.role !== 'owner') return 'invalid_link' as const;
  const [taken] = await tx.select({ id: user.id }).from(user).where(eq(user.email, change.email)).limit(1);
  return taken ? 'email_taken' as const : null;
}

/**
 * Mints the confirmation token for a still-valid change and stores only its
 * digest, like the owner invitation: a retry or a resend replaces the digest,
 * so only the newest mailed link works. Returns null for a change that is gone,
 * expired or no longer valid, which the delivery then skips.
 */
export async function prepareOwnerEmailChangeDelivery(input: { businessId: string; changeId: string }) {
  if (!input || !uuidPattern.test(input.businessId) || !uuidPattern.test(input.changeId)) return null;
  return withTenantContext(input.businessId, async (tx) => {
    const [change] = await tx.select().from(ownerEmailChange)
      .where(and(eq(ownerEmailChange.businessId, input.businessId), eq(ownerEmailChange.id, input.changeId)));
    if (!change || change.expiresAt.getTime() <= Date.now()) return null;
    // The account first, as request and confirmation lock it.
    const [account] = await tx.select({ isPlatformAdmin: user.isPlatformAdmin, locale: user.locale }).from(user)
      .where(eq(user.id, change.userId)).for('update');
    if (!account || account.isPlatformAdmin || await emailChangeRefusal(tx, change)) return null;
    const [tenant] = await tx.select({ name: business.name, subdomain: business.subdomain, timeZone: business.timeZone })
      .from(business).where(eq(business.id, input.businessId));
    if (!tenant) return null;

    const token = randomBytes(32).toString('base64url');
    const [prepared] = await tx.update(ownerEmailChange).set({ tokenHash: hashToken(token) })
      .where(and(eq(ownerEmailChange.businessId, input.businessId), eq(ownerEmailChange.id, change.id)))
      .returning({ email: ownerEmailChange.email, expiresAt: ownerEmailChange.expiresAt });
    if (!prepared) return null;
    return { change: prepared, business: tenant, locale: account.locale === 'en' ? 'en' as const : 'et' as const, token };
  });
}
