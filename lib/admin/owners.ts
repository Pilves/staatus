import { createHash } from 'node:crypto';
import { and, asc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business, membership, ownerEmailChange, ownerInvitation, session, user } from '../../db/schema';
import { sessionCookieName } from '../auth/http';
import { adminAccessError, type AdminRequest, type BusinessSummary } from './businesses';

type OwnerSummary = { id: string; email: string };
type InvitationSummary = { email: string; expiresAt: string; status: 'pending' | 'expired' };
/** An owner with their pending login email change (ADR 0052), if the admin requested one here. */
type OwnerListing = OwnerSummary & { emailChange?: InvitationSummary };
type AccessError = 'invalid_business_id' | 'not_found' | 'unauthorized' | 'forbidden';
type AssignmentError = AccessError | 'invalid_request' | 'account_not_found' | 'account_ineligible'
  | 'owner_exists' | 'membership_exists';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ownerInput = z.object({ email: z.string().trim().toLowerCase().max(320).email() }).strict();
const businessColumns = { id: business.id, name: business.name, subdomain: business.subdomain };

export async function getBusinessOwners(
  request: AdminRequest,
  businessId: string,
): Promise<{ business: BusinessSummary; owners: OwnerListing[]; invitation: InvitationSummary | null } | { error: AccessError }> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };
  const token = request.cookies.get(sessionCookieName())?.value;
  if (!token) return { error: 'unauthorized' };

  return withTenantContext(businessId, async (tx) => {
    // Assignment, invitation replacement and acceptance lock this row before changing ownership.
    const [tenant] = await tx.select(businessColumns).from(business).where(eq(business.id, businessId)).for('share');
    if (!tenant) return { error: 'not_found' };
    // Authority may have been revoked while waiting for the business lock.
    const [identity] = await tx.select({ isPlatformAdmin: user.isPlatformAdmin }).from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(and(eq(session.tokenHash, createHash('sha256').update(token).digest('hex')), gt(session.expiresAt, new Date())))
      .limit(1);
    if (!identity) return { error: 'unauthorized' };
    if (!identity.isPlatformAdmin) return { error: 'forbidden' };
    const owners = await tx.select({ id: user.id, email: user.email }).from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(and(eq(membership.businessId, businessId), eq(membership.role, 'owner')))
      .orderBy(asc(user.email), asc(user.id));
    const summary = (pending: { email: string; expiresAt: Date }): InvitationSummary => ({
      email: pending.email,
      expiresAt: pending.expiresAt.toISOString(),
      status: pending.expiresAt.getTime() <= Date.now() ? 'expired' : 'pending',
    });
    if (owners.length) {
      const changes = await tx.select({ userId: ownerEmailChange.userId, email: ownerEmailChange.email, expiresAt: ownerEmailChange.expiresAt })
        .from(ownerEmailChange).where(eq(ownerEmailChange.businessId, businessId));
      return {
        business: tenant,
        owners: owners.map((owner) => {
          const change = changes.find((row) => row.userId === owner.id);
          return change ? { ...owner, emailChange: summary(change) } : owner;
        }),
        invitation: null,
      };
    }
    const [invitation] = await tx.select({ email: ownerInvitation.email, expiresAt: ownerInvitation.expiresAt })
      .from(ownerInvitation).where(eq(ownerInvitation.businessId, businessId));
    return { business: tenant, owners: [], invitation: invitation ? summary(invitation) : null };
  });
}

export async function assignBusinessOwner(
  request: AdminRequest,
  businessId: string,
  input: unknown,
): Promise<{ business: BusinessSummary; owner: OwnerSummary } | { error: AssignmentError }> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };
  const parsed = ownerInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(businessId, async (tx) => {
    // Serialize initial-owner assignments even when the business has no membership rows.
    const [tenant] = await tx.select(businessColumns).from(business)
      .where(eq(business.id, businessId)).for('update');
    if (!tenant) return { error: 'not_found' };

    // Prevent eligibility changes or account deletion until this assignment commits.
    const [account] = await tx.select({
      id: user.id, email: user.email, passwordHash: user.passwordHash, isPlatformAdmin: user.isPlatformAdmin,
    }).from(user).where(eq(user.email, parsed.data.email)).for('share');
    if (!account) return { error: 'account_not_found' };
    if (!account.passwordHash || account.isPlatformAdmin) return { error: 'account_ineligible' };

    const owners = await tx.select({ userId: membership.userId }).from(membership)
      .where(and(eq(membership.businessId, businessId), eq(membership.role, 'owner')));
    if (owners.some((owner) => owner.userId !== account.id)) return { error: 'owner_exists' };

    const [member] = await tx.select({ role: membership.role }).from(membership)
      .where(and(eq(membership.businessId, businessId), eq(membership.userId, account.id)))
      .for('update');
    if (member && member.role !== 'owner') return { error: 'membership_exists' };
    if (!member) {
      const [created] = await tx.insert(membership)
        .values({ businessId, userId: account.id, role: 'owner' })
        .onConflictDoNothing().returning({ userId: membership.userId });
      if (!created) return { error: 'membership_exists' };
    }
    return { business: tenant, owner: { id: account.id, email: account.email } };
  });
}
