import { randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business, employee, employeeInvitation, membership, user } from '../../db/schema/index';
import type { GoogleIdentity } from '../auth/google';
import { googleInvitationAccount } from '../auth/google-account';
import { invitationDigest as digest } from '../auth/owner-invitation-state';
import { hashPassword, isValidPassword, verifyPassword } from '../auth/password';
import { enqueueEmployeeInvitation } from '../jobs/employee-invitation';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { readableEmployee, tenantStaffAccess, type OwnerAccessError, type OwnerRequest } from '../auth/tenant-access';
import { uuidPattern } from './input';
import type { Tx } from '../../db/tx';

/**
 * Employee invitation and registration (§3.6, §3.8).
 *
 * An employee record is shared business data; this is what turns one into someone
 * who can sign in. An owner — or a location manager for an employee at one of
 * their locations — issues the invitation, the delivery job mails a link, and
 * accepting it writes the `membership` row and `employee.user_id` that
 * `employeeAccess` needs.
 *
 * The token is minted by the delivery job and only its digest is stored
 * (`public.owner_invitation`'s rule): a row created where no mailer is
 * configured carries no usable token, so "created but not delivered" cannot
 * become "accepted by whoever guessed the row".
 */

/** §3.6 gives no figure; 7 days is the owner's decision for this package. */
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type EmployeeInvitationStatus = 'not_invited' | 'pending' | 'expired' | 'accepted';
/** `expiresAt` is set only while an invitation is live; the UI dates the label from it. */
export type EmployeeInvitationState = { status: EmployeeInvitationStatus; expiresAt: string | null };
export type EmployeeInvitationSummary = {
  id: string;
  employeeId: string;
  email: string;
  expiresAt: string;
};

type InvitationError = OwnerAccessError | 'invalid_id' | 'already_linked' | 'no_email';

const columns = {
  id: employeeInvitation.id,
  employeeId: employeeInvitation.employeeId,
  email: employeeInvitation.email,
  expiresAt: employeeInvitation.expiresAt,
};

const acceptanceInput = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().refine(isValidPassword),
  privacyAccepted: z.literal(true),
}).strict();

const invitableEmail = z.string().max(320).email();

function summary(row: { id: string; employeeId: string; email: string; expiresAt: Date }): EmployeeInvitationSummary {
  return { ...row, expiresAt: row.expiresAt.toISOString() };
}

/**
 * What the employee list shows per row. The login link is the authority — an
 * accepted invitation is one whose person can sign in — so `employee.user_id`
 * decides `accepted` and the invitation row only dates the live one. An expired
 * invitation is called expired rather than folded into "not invited": the owner
 * sent something, and it failing silently is what they need to see.
 */
export function invitationState(
  userId: string | null,
  expiresAt: Date | null,
  now = Date.now(),
): EmployeeInvitationState {
  if (userId) return { status: 'accepted', expiresAt: null };
  if (!expiresAt) return { status: 'not_invited', expiresAt: null };
  return expiresAt.getTime() > now
    ? { status: 'pending', expiresAt: expiresAt.toISOString() }
    : { status: 'expired', expiresAt: null };
}

/**
 * Issues or re-issues the invitation. Re-inviting deletes the live row and
 * writes a new one, so the previous token dies with it and a queued delivery
 * for it finds nothing — the same reason `owner_invitation` replaces rather
 * than updates.
 */
export async function inviteEmployee(
  request: OwnerRequest,
  employeeId: string,
  locale: 'en' | 'et' = 'en',
): Promise<{ invitation: EmployeeInvitationSummary } | { error: InvitationError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const scope = await readableEmployee(tx, access, employeeId);
    if (scope !== 'ok') return { error: scope };
    return issueEmployeeInvitation(tx, access, employeeId, locale);
  });
}

/**
 * The write behind `inviteEmployee`, for a caller inside the tenant
 * transaction that has already established it may reach this employee (the
 * team import, for people it has just created).
 */
export async function issueEmployeeInvitation(
  tx: Tx,
  access: { businessId: string; userId: string },
  employeeId: string,
  locale: 'en' | 'et',
): Promise<{ invitation: EmployeeInvitationSummary } | { error: InvitationError }> {
  const [subject] = await tx.select({ email: employee.email, userId: employee.userId }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId))).for('update');
  if (!subject) return { error: 'not_found' as const };
  if (subject.userId) return { error: 'already_linked' as const };
  const email = subject.email?.trim().toLowerCase() ?? '';
  // Also the guard on an erased employee: `[deleted]` is not an address.
  if (!invitableEmail.safeParse(email).success) return { error: 'no_email' as const };

  await tx.delete(employeeInvitation).where(and(
    eq(employeeInvitation.businessId, access.businessId),
    eq(employeeInvitation.employeeId, employeeId),
    isNull(employeeInvitation.acceptedAt),
    isNull(employeeInvitation.revokedAt),
  ));
  const now = new Date();
  const [invitation] = await tx.insert(employeeInvitation).values({
    businessId: access.businessId,
    employeeId,
    email,
    createdByUserId: access.userId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
  }).returning(columns);
  await enqueueEmployeeInvitation(tx, {
    businessId: access.businessId, invitationId: invitation.id, locale,
  });
  return { invitation: summary(invitation) };
}

/** Stamps `revoked_at`, which both kills the token and frees the partial unique index. */
export async function revokeEmployeeInvitation(
  request: OwnerRequest,
  employeeId: string,
): Promise<{ invitation: EmployeeInvitationSummary } | { error: InvitationError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const scope = await readableEmployee(tx, access, employeeId);
    if (scope !== 'ok') return { error: scope };

    const [revoked] = await tx.update(employeeInvitation)
      .set({ revokedAt: new Date(), tokenHash: null })
      .where(and(
        eq(employeeInvitation.businessId, access.businessId),
        eq(employeeInvitation.employeeId, employeeId),
        isNull(employeeInvitation.acceptedAt),
        isNull(employeeInvitation.revokedAt),
      ))
      .returning(columns);
    if (!revoked) return { error: 'not_found' as const };
    return { invitation: summary(revoked) };
  });
}

/**
 * Mints the token for one queued delivery and stores its digest. Returns null
 * for an invitation that was revoked, accepted or replaced while the job sat in
 * the queue, which is the whole reason the token is not minted at creation.
 */
export async function prepareEmployeeInvitationDelivery(input: { businessId: string; invitationId: string }) {
  if (!input || !uuidPattern.test(input.businessId) || !uuidPattern.test(input.invitationId)) return null;
  return withTenantContext(input.businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id, name: business.name, subdomain: business.subdomain, timeZone: business.timeZone })
      .from(business).where(eq(business.id, input.businessId)).for('update');
    if (!tenant) return null;

    const [candidate] = await tx.select({ employeeId: employeeInvitation.employeeId }).from(employeeInvitation)
      .where(and(eq(employeeInvitation.id, input.invitationId), eq(employeeInvitation.businessId, input.businessId)));
    if (!candidate) return null;
    // Employee first, then invitation: issuing, editing and accepting use this order.
    const [subject] = await tx.select({ email: employee.email, userId: employee.userId, erasedAt: employee.erasedAt })
      .from(employee).where(and(eq(employee.id, candidate.employeeId), eq(employee.businessId, input.businessId))).for('update');
    if (!subject || subject.userId || subject.erasedAt) return null;

    const [invitation] = await tx.select(columns).from(employeeInvitation).where(and(
      eq(employeeInvitation.id, input.invitationId),
      eq(employeeInvitation.businessId, input.businessId),
      isNull(employeeInvitation.acceptedAt),
      isNull(employeeInvitation.revokedAt),
    )).for('update');
    if (!invitation || invitation.expiresAt.getTime() <= Date.now() ||
      subject.email?.trim().toLowerCase() !== invitation.email) return null;

    const token = randomBytes(32).toString('base64url');
    await tx.update(employeeInvitation).set({ tokenHash: digest(token) }).where(and(
      eq(employeeInvitation.id, input.invitationId),
      eq(employeeInvitation.businessId, input.businessId),
    ));
    return { invitation: summary(invitation), business: tenant, token };
  });
}

/** The proof that the person holding the link is the invited address's login. */
type Proof = { password: string; passwordHash: string } | { google: GoogleIdentity };
type Acceptance = { ok: true; userId: string } | { error: 'invalid_invitation' | 'invalid_credentials' | 'google_mismatch' };

/**
 * Accepts the invitation on the tenant host it was issued for.
 *
 * Two paths, and the difference is who proves what. With no account for the
 * invited address, the password becomes that account's password. With one — the
 * same person owning another tenant, or an account Google SSO matched — the
 * password submitted must be THAT account's, verified before anything is
 * attached: the invitation says an address was invited, not that whoever holds
 * the link owns the mailbox. A duplicate account is never created, because the
 * identity is global (ADR 0005) and a second one would split their sign-in.
 */
export async function acceptEmployeeInvitation(
  request: Pick<OwnerRequest, 'headers'>,
  input: unknown,
): Promise<{ ok: true } | { error: 'invalid_invitation' | 'invalid_credentials' }> {
  const invalid = { error: 'invalid_invitation' as const };
  const parsed = acceptanceInput.safeParse(input);
  if (!parsed.success) return invalid;
  const businessId = await invitedBusiness(request);
  if (!businessId) return invalid;
  // Hashed before the transaction opens, like the owner flow: bcrypt at cost 12
  // is not work to hold row locks through.
  const passwordHash = await hashPassword(parsed.data.password);
  const result = await accept(businessId, digest(parsed.data.token),
    { password: parsed.data.password, passwordHash });
  // A password is never refused as a Google mismatch; the mapping only narrows the type.
  if ('error' in result) return { error: result.error === 'google_mismatch' ? 'invalid_invitation' : result.error };
  return { ok: true };
}

/**
 * The same acceptance with a verified Google identity as the proof (ADR 0063):
 * `googleInvitationAccount` decides the login, everything else is the password
 * path's. The token's digest comes from the sign-in cookie the invitation page
 * started.
 */
export async function acceptEmployeeInvitationWithGoogle(
  request: Pick<OwnerRequest, 'headers'>,
  tokenHash: string,
  google: GoogleIdentity,
): Promise<Acceptance> {
  const businessId = await invitedBusiness(request);
  if (!businessId || !/^[0-9a-f]{64}$/.test(tokenHash)) return { error: 'invalid_invitation' };
  return accept(businessId, tokenHash, { google });
}

async function invitedBusiness(request: Pick<OwnerRequest, 'headers'>) {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  return host.kind === 'tenant' ? resolveBusinessId(host.subdomain) : null;
}

async function accept(businessId: string, tokenHash: string, proof: Proof): Promise<Acceptance> {
  const invalid = { error: 'invalid_invitation' as const };
  return withTenantContext(businessId, async (tx) => {
    const liveToken = and(
      eq(employeeInvitation.businessId, businessId), eq(employeeInvitation.tokenHash, tokenHash),
      isNull(employeeInvitation.acceptedAt), isNull(employeeInvitation.revokedAt),
    );
    const [candidate] = await tx.select({ employeeId: employeeInvitation.employeeId })
      .from(employeeInvitation).where(liveToken);
    if (!candidate) return invalid;
    // The initial lookup finds the employee; authority is rechecked after its lock.
    const [subject] = await tx.select({ id: employee.id, userId: employee.userId,
      erasedAt: employee.erasedAt, email: employee.email }).from(employee)
      .where(and(eq(employee.id, candidate.employeeId), eq(employee.businessId, businessId))).for('update');
    if (!subject || subject.userId || subject.erasedAt) return invalid;

    const [invitation] = await tx.select({ id: employeeInvitation.id,
      email: employeeInvitation.email, expiresAt: employeeInvitation.expiresAt })
      .from(employeeInvitation).where(liveToken).for('update');
    if (!invitation || invitation.expiresAt.getTime() <= Date.now() ||
      subject.email?.trim().toLowerCase() !== invitation.email) return invalid;

    let userId: string;
    if ('google' in proof) {
      const account = await googleInvitationAccount(tx, invitation.email, proof.google);
      if (account === 'mismatch') return { error: 'google_mismatch' as const };
      if (!account) return invalid;
      userId = account.id;
    } else {
      // `user` is the global identity and carries no RLS, so this reads every
      // tenant's accounts by design — matching one is the point (§3.6).
      const [existing] = await tx.select({ id: user.id, passwordHash: user.passwordHash,
        privacyNoticeAcceptedAt: user.privacyNoticeAcceptedAt })
        .from(user).where(eq(user.email, invitation.email)).for('update');

      if (existing) {
        if (!existing.passwordHash || !await verifyPassword(proof.password, existing.passwordHash)) {
          return { error: 'invalid_credentials' as const };
        }
        userId = existing.id;
        // Article 13 transparency: the notice was shown on this form, and an
        // account created before onboarding recorded it has never acknowledged one.
        if (!existing.privacyNoticeAcceptedAt) {
          await tx.update(user).set({ privacyNoticeAcceptedAt: new Date() }).where(eq(user.id, existing.id));
        }
      } else {
        // A concurrent registration wins without ever changing its credentials.
        const [created] = await tx.insert(user)
          .values({ email: invitation.email, passwordHash: proof.passwordHash, privacyNoticeAcceptedAt: new Date() })
          .onConflictDoNothing({ target: user.email }).returning({ id: user.id });
        if (!created) return invalid;
        userId = created.id;
      }
    }

    // Never a downgrade: someone already holding `owner` or `location_manager`
    // in this tenant keeps it and simply gains the employee record.
    await tx.insert(membership).values({ businessId, userId, role: 'employee' })
      .onConflictDoNothing({ target: [membership.userId, membership.businessId] });

    const [linked] = await tx.update(employee).set({ userId })
      .where(and(eq(employee.id, subject.id), eq(employee.businessId, businessId), isNull(employee.userId)))
      .returning({ id: employee.id });
    if (!linked) return invalid;

    await tx.update(employeeInvitation).set({ acceptedAt: new Date(), tokenHash: null })
      .where(and(eq(employeeInvitation.id, invitation.id), eq(employeeInvitation.businessId, businessId)));
    return { ok: true as const, userId };
  });
}
