import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { business, membership, ownerInvitation, user } from '../../db/schema';

export const invitationUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const invitationColumns = {
  id: ownerInvitation.id, businessId: ownerInvitation.businessId,
  email: ownerInvitation.email, expiresAt: ownerInvitation.expiresAt,
};
type TenantTransaction = Parameters<Parameters<typeof withTenantContext>[1]>[0];

export function invitationDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

// Call only after locking the business row, matching manual initial-owner assignment.
export async function eligibleInvitation(tx: TenantTransaction, businessId: string) {
  const [invitation] = await tx.select().from(ownerInvitation)
    .where(eq(ownerInvitation.businessId, businessId));
  if (!invitation || invitation.expiresAt.getTime() <= Date.now()) return null;

  const [inviter] = await tx.select({ isPlatformAdmin: user.isPlatformAdmin }).from(user)
    .where(eq(user.id, invitation.requestedByUserId)).for('share');
  if (!inviter?.isPlatformAdmin || invitation.expiresAt.getTime() <= Date.now()) return null;
  const [owner] = await tx.select({ userId: membership.userId }).from(membership)
    .where(and(eq(membership.businessId, businessId), eq(membership.role, 'owner'))).limit(1);
  if (owner) return null;
  // An existing account may accept (ADR 0036), but not one that cannot sign in
  // on a tenant host or already holds another role here.
  const [account] = await tx.select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin }).from(user)
    .where(eq(user.email, invitation.email)).limit(1);
  if (!account) return invitation;
  if (account.isPlatformAdmin) return null;
  const [member] = await tx.select({ userId: membership.userId }).from(membership)
    .where(and(eq(membership.businessId, businessId), eq(membership.userId, account.id))).limit(1);
  return member ? null : invitation;
}

export async function prepareOwnerInvitationDelivery(input: { businessId: string; invitationId: string }) {
  if (!input || !invitationUuidPattern.test(input.businessId) || !invitationUuidPattern.test(input.invitationId)) return null;
  return withTenantContext(input.businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id, name: business.name, subdomain: business.subdomain, timeZone: business.timeZone }).from(business)
      .where(eq(business.id, input.businessId)).for('update');
    if (!tenant) return null;
    const invitation = await eligibleInvitation(tx, input.businessId);
    if (!invitation || invitation.id !== input.invitationId) return null;

    const token = randomBytes(32).toString('base64url');
    const [prepared] = await tx.update(ownerInvitation).set({ tokenHash: invitationDigest(token) })
      .where(and(eq(ownerInvitation.businessId, input.businessId), eq(ownerInvitation.id, input.invitationId)))
      .returning(invitationColumns);
    return { invitation: prepared, business: tenant, token };
  });
}
