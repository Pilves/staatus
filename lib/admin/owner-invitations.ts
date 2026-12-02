import 'next/dist/compiled/server-only';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business, membership, ownerInvitation, session, user } from '../../db/schema';
import type { GoogleIdentity } from '../auth/google';
import { googleInvitationAccount } from '../auth/google-account';
import { sessionCookieName } from '../auth/http';
import { hashPassword, isValidPassword, verifyPassword } from '../auth/password';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { adminAccessError, type AdminRequest } from './businesses';
import { eligibleInvitation, invitationColumns, invitationDigest as digest, invitationUuidPattern as uuidPattern } from '../auth/owner-invitation-state';
import type { TenantTransaction } from '../jobs/enqueue';
import { enqueueOwnerInvitation } from '../jobs/owner-invitation';

export { prepareOwnerInvitationDelivery } from '../auth/owner-invitation-state';
const requestInput = z.object({ email: z.string().trim().toLowerCase().max(320).email() }).strict();
const acceptanceInput = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().refine(isValidPassword),
  privacyAccepted: z.literal(true),
}).strict();
export async function requestOwnerInvitation(request: AdminRequest, businessId: string, input: unknown, locale: 'en' | 'et' = 'en') {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' as const };
  const parsed = requestInput.safeParse(input);
  if (!parsed.success || (locale !== 'en' && locale !== 'et')) return { error: 'invalid_request' as const };
  const token = request.cookies.get(sessionCookieName())?.value;
  if (!token) return { error: 'unauthorized' as const };

  return withTenantContext(businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id }).from(business)
      .where(eq(business.id, businessId)).for('update');
    if (!tenant) return { error: 'not_found' as const };

    const tokenHash = digest(token);
    const [candidate] = await tx.select({ userId: session.userId }).from(session)
      .where(eq(session.tokenHash, tokenHash));
    if (!candidate) return { error: 'unauthorized' as const };
    // Lock user before session, matching password reset's user→session order.
    const [admin] = await tx.select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin }).from(user)
      .where(eq(user.id, candidate.userId)).for('share');
    const [currentSession] = await tx.select({ expiresAt: session.expiresAt }).from(session)
      .where(and(eq(session.tokenHash, tokenHash), eq(session.userId, candidate.userId))).for('share');
    if (!admin || !currentSession || currentSession.expiresAt.getTime() <= Date.now()) {
      return { error: 'unauthorized' as const };
    }
    if (!admin.isPlatformAdmin) return { error: 'forbidden' as const };

    const [owner] = await tx.select({ userId: membership.userId }).from(membership)
      .where(and(eq(membership.businessId, businessId), eq(membership.role, 'owner'))).limit(1);
    if (owner) return { error: 'owner_exists' as const };
    // Manual assignment's rule: an account with another role here is not promoted.
    const [member] = await tx.select({ userId: membership.userId }).from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(and(eq(membership.businessId, businessId), eq(user.email, parsed.data.email))).limit(1);
    if (member) return { error: 'membership_exists' as const };
    return createOwnerInvitation(tx, businessId, parsed.data.email, admin.id, locale);
  });
}

/**
 * Replaces the business's pending invitation and queues its email, inside the
 * caller's tenant transaction; the caller has checked admin authority. Account
 * approval shares it so both paths invite the same way. An address
 * that already has an account is invited like any other (ADR 0036); only a
 * platform admin's is refused, because it can never sign in on a tenant host.
 */
export async function createOwnerInvitation(tx: TenantTransaction, businessId: string, email: string,
  adminId: string, locale: 'en' | 'et') {
  const [account] = await tx.select({ isPlatformAdmin: user.isPlatformAdmin }).from(user)
    .where(eq(user.email, email)).limit(1);
  if (account?.isPlatformAdmin) return { error: 'account_ineligible' as const };

  const now = new Date();
  await tx.delete(ownerInvitation).where(eq(ownerInvitation.businessId, businessId));
  const [invitation] = await tx.insert(ownerInvitation).values({
    id: randomUUID(), businessId, email, requestedByUserId: adminId,
    createdAt: now, expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
  }).returning(invitationColumns);
  await enqueueOwnerInvitation(tx, { businessId, invitationId: invitation.id, locale });
  return { invitation };
}

type Proof = { password: string; passwordHash: string } | { google: GoogleIdentity };
type Acceptance = { ok: true; userId: string } | { error: 'invalid_invitation' | 'invalid_credentials' | 'google_mismatch' };

/**
 * Accepts on the invited tenant host, signed in or not. With no account for the
 * invited address the password becomes the new account's; with one, it must be
 * that account's current password, checked before anything is written, and the
 * account gains owner here and nothing anywhere else (ADR 0036, the employee
 * invitation's rule).
 */
export async function acceptOwnerInvitation(request: Pick<AdminRequest, 'headers'>, input: unknown):
  Promise<{ ok: true } | { error: 'invalid_invitation' | 'invalid_credentials' }> {
  const invalid = { error: 'invalid_invitation' as const };
  const parsed = acceptanceInput.safeParse(input);
  if (!parsed.success) return invalid;
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return invalid;
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return invalid;
  const passwordHash = await hashPassword(parsed.data.password);
  const result = await accept(businessId, host.subdomain, digest(parsed.data.token),
    { password: parsed.data.password, passwordHash });
  // A password is never refused as a Google mismatch; the mapping only narrows the type.
  if ('error' in result) return { error: result.error === 'google_mismatch' ? 'invalid_invitation' : result.error };
  return { ok: true };
}

/**
 * The same acceptance with a verified Google identity as the proof (ADR 0063):
 * `googleInvitationAccount` decides the account, everything else is the
 * password path's. The token's digest comes from the sign-in cookie the page
 * started.
 */
export async function acceptOwnerInvitationWithGoogle(request: Pick<AdminRequest, 'headers'>, tokenHash: string,
  google: GoogleIdentity): Promise<Acceptance> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant' || !/^[0-9a-f]{64}$/.test(tokenHash)) return { error: 'invalid_invitation' };
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return { error: 'invalid_invitation' };
  return accept(businessId, host.subdomain, tokenHash, { google });
}

async function accept(businessId: string, subdomain: string, tokenHash: string, proof: Proof): Promise<Acceptance> {
  const invalid = { error: 'invalid_invitation' as const };
  const refused = new Error('invalid_invitation');

  try {
    return await withTenantContext(businessId, async (tx) => {
      const [tenant] = await tx.select({ id: business.id }).from(business)
        .where(and(eq(business.id, businessId), eq(business.subdomain, subdomain))).for('update');
      if (!tenant) return invalid;
      const invitation = await eligibleInvitation(tx, businessId);
      if (!invitation || invitation.tokenHash !== tokenHash) return invalid;

      let userId: string;
      if ('google' in proof) {
        const account = await googleInvitationAccount(tx, invitation.email, proof.google);
        if (account === 'mismatch') return { error: 'google_mismatch' as const };
        if (!account) return invalid;
        // Rolled back, so a Google link written for it does not stay behind.
        if (account.isPlatformAdmin) throw refused;
        userId = account.id;
      } else {
        // `user` is global and carries no RLS: matching the invited address across tenants is the point.
        const [existing] = await tx.select({ id: user.id, passwordHash: user.passwordHash,
          isPlatformAdmin: user.isPlatformAdmin, privacyNoticeAcceptedAt: user.privacyNoticeAcceptedAt })
          .from(user).where(eq(user.email, invitation.email)).for('update');
        if (existing) {
          if (existing.isPlatformAdmin) return invalid;
          // The link proves the mailbox was invited, not who holds it; a Google-only account has no password to prove.
          if (!existing.passwordHash || !await verifyPassword(proof.password, existing.passwordHash)) {
            return { error: 'invalid_credentials' as const };
          }
          userId = existing.id;
          if (!existing.privacyNoticeAcceptedAt) {
            await tx.update(user).set({ privacyNoticeAcceptedAt: new Date() }).where(eq(user.id, existing.id));
          }
        } else {
          // A concurrent registration wins without ever changing its global credentials.
          const [created] = await tx.insert(user)
            .values({ email: invitation.email, passwordHash: proof.passwordHash, privacyNoticeAcceptedAt: new Date() })
            .onConflictDoNothing({ target: user.email }).returning({ id: user.id });
          if (!created) return invalid;
          userId = created.id;
        }
      }
      // A uniqueness or row-lock wait can outlast expiry; rollback also removes a newly inserted user.
      if (invitation.expiresAt.getTime() <= Date.now()) throw refused;
      const [joined] = await tx.insert(membership).values({ businessId, userId, role: 'owner' })
        .onConflictDoNothing({ target: [membership.userId, membership.businessId] }).returning({ userId: membership.userId });
      // A role gained here since the eligibility read is not promoted (manual assignment's rule).
      if (!joined) throw refused;
      await tx.delete(ownerInvitation)
        .where(and(eq(ownerInvitation.businessId, businessId), eq(ownerInvitation.id, invitation.id)));
      return { ok: true as const, userId };
    });
  } catch (error) {
    if (error === refused) return invalid;
    throw error;
  }
}
