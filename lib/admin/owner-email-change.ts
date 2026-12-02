import 'next/dist/compiled/server-only';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business, membership, ownerEmailChange, passwordResetToken, session, user } from '../../db/schema';
import { sessionCookieName } from '../auth/http';
import { emailChangeRefusal } from '../auth/owner-email-change-state';
import { verifyPassword } from '../auth/password';
import { hashToken, isValidToken } from '../auth/session';
import { listWorkplaces } from '../auth/workplaces';
import type { TenantTransaction } from '../jobs/enqueue';
import { enqueueEmailChange } from '../jobs/email-change';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { adminAccessError, type AdminRequest } from './businesses';

export { prepareOwnerEmailChangeDelivery } from '../auth/owner-email-change-state';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const requestInput = z.object({ email: z.string().trim().toLowerCase().max(320).email() }).strict();
const confirmationInput = z.object({ token: z.string().refine(isValidToken), password: z.string().max(256) }).strict();
const addressInput = z.object({ token: z.string().refine(isValidToken) }).strict();
const changeColumns = {
  id: ownerEmailChange.id, userId: ownerEmailChange.userId,
  email: ownerEmailChange.email, expiresAt: ownerEmailChange.expiresAt,
};
// The owner invitation's validity (ADR 0036): the link must survive a working day.
const VALIDITY_MS = 24 * 60 * 60 * 1000;
// Wrong passwords a link survives; the next one spends it, so its holder gets this many guesses.
const MAX_WRONG_PASSWORDS = 5;

/** Platform authority re-read inside the tenant transaction, as `requestOwnerInvitation` does. */
async function currentAdmin(tx: TenantTransaction, sessionToken: string): Promise<{ id: string } | { error: 'unauthorized' | 'forbidden' }> {
  const tokenHash = hashToken(sessionToken);
  const [candidate] = await tx.select({ userId: session.userId }).from(session).where(eq(session.tokenHash, tokenHash));
  if (!candidate) return { error: 'unauthorized' };
  // User before session, matching password reset's user→session order.
  const [admin] = await tx.select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin }).from(user)
    .where(eq(user.id, candidate.userId)).for('share');
  const [current] = await tx.select({ expiresAt: session.expiresAt }).from(session)
    .where(and(eq(session.tokenHash, tokenHash), eq(session.userId, candidate.userId))).for('share');
  if (!admin || !current || current.expiresAt.getTime() <= Date.now()) return { error: 'unauthorized' };
  if (!admin.isPlatformAdmin) return { error: 'forbidden' };
  return { id: admin.id };
}

/** Admin access, ids and the session cookie: everything checked before the tenant transaction. */
type PreflightError = 'not_found' | 'unauthorized' | 'forbidden' | 'invalid_business_id' | 'invalid_request';
type ChangeSummary = { id: string; userId: string; email: string; expiresAt: string };
async function preflight(request: AdminRequest, businessId: string, userId: string): Promise<{ token: string } | { error: PreflightError }> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };
  if (!uuidPattern.test(userId)) return { error: 'invalid_request' };
  const token = request.cookies.get(sessionCookieName())?.value;
  return token ? { token } : { error: 'unauthorized' };
}

/**
 * Stores a pending change of an owner's login email and queues its
 * confirmation mail to the new address and a heads-up to the current one (ADR
 * 0052). Nothing about the account changes here. A request replaces the
 * account's pending change in this business, so its link dies; a live one
 * pending in another business is refused, never silently replaced, and an
 * expired one there is deleted first.
 */
export async function requestOwnerEmailChange(request: AdminRequest, businessId: string, userId: string, input: unknown):
  Promise<{ change: ChangeSummary } | { error: PreflightError | 'not_owner' | 'email_taken' | 'change_pending_elsewhere' }> {
  const checked = await preflight(request, businessId, userId);
  if ('error' in checked) return checked;
  const parsed = requestInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const store = () => storeEmailChange(businessId, userId, parsed.data.email, checked.token);

  const result = await store();
  if ('change' in result || result.error !== 'change_pending_elsewhere') return result;
  // The other business's row is invisible here. The membership foreign key puts it in one of the
  // account's own workplaces, so each is swept for an expired row in its own tenant transaction.
  let purged = 0;
  for (const workplace of await listWorkplaces(userId)) {
    if (workplace.businessId === businessId) continue;
    purged += (await withTenantContext(workplace.businessId, (tx) => tx.delete(ownerEmailChange)
      .where(and(eq(ownerEmailChange.businessId, workplace.businessId), eq(ownerEmailChange.userId, userId),
        lte(ownerEmailChange.expiresAt, new Date())))
      .returning({ id: ownerEmailChange.id }))).length;
  }
  return purged ? store() : result;
}

async function storeEmailChange(businessId: string, userId: string, email: string, sessionToken: string):
  Promise<{ change: ChangeSummary } | { error: PreflightError | 'not_owner' | 'email_taken' | 'change_pending_elsewhere' }> {
  return withTenantContext(businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id }).from(business).where(eq(business.id, businessId)).for('share');
    if (!tenant) return { error: 'not_found' };
    const admin = await currentAdmin(tx, sessionToken);
    if ('error' in admin) return admin;

    // The account first, as confirmation and password reset lock it.
    const [account] = await tx.select({ email: user.email, isPlatformAdmin: user.isPlatformAdmin, locale: user.locale }).from(user)
      .where(eq(user.id, userId)).for('update');
    const [member] = await tx.select({ role: membership.role }).from(membership)
      .where(and(eq(membership.businessId, businessId), eq(membership.userId, userId))).for('share');
    if (!account || account.isPlatformAdmin || member?.role !== 'owner') return { error: 'not_owner' };
    // `user` is global and carries no RLS: any account's address, a platform admin's included, is taken.
    const [taken] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);
    if (taken) return { error: 'email_taken' };

    await tx.delete(ownerEmailChange)
      .where(and(eq(ownerEmailChange.businessId, businessId), eq(ownerEmailChange.userId, userId)));
    const now = new Date();
    // `user_id` is unique across tenants; another business's pending row is invisible here and wins.
    const [change] = await tx.insert(ownerEmailChange).values({
      businessId, userId, email, requestedByUserId: admin.id,
      createdAt: now, expiresAt: new Date(now.getTime() + VALIDITY_MS),
    }).onConflictDoNothing({ target: ownerEmailChange.userId }).returning(changeColumns);
    if (!change) return { error: 'change_pending_elsewhere' };
    await enqueueEmailChange(tx, { kind: 'confirm', businessId, changeId: change.id });
    await enqueueEmailChange(tx, { kind: 'started', email: account.email, locale: account.locale === 'en' ? 'en' : 'et' });
    return { change: { ...change, expiresAt: change.expiresAt.toISOString() } };
  });
}

/** Withdraws the account's pending change in this business; its link stops working at once. */
export async function cancelOwnerEmailChange(request: AdminRequest, businessId: string, userId: string):
  Promise<{ ok: true } | { error: PreflightError }> {
  const checked = await preflight(request, businessId, userId);
  if ('error' in checked) return checked;

  return withTenantContext(businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id }).from(business).where(eq(business.id, businessId)).for('share');
    if (!tenant) return { error: 'not_found' as const };
    const admin = await currentAdmin(tx, checked.token);
    if ('error' in admin) return admin;
    const removed = await tx.delete(ownerEmailChange)
      .where(and(eq(ownerEmailChange.businessId, businessId), eq(ownerEmailChange.userId, userId)))
      .returning({ id: ownerEmailChange.id });
    return removed.length ? { ok: true as const } : { error: 'not_found' as const };
  });
}

function isEmailConflict(error: unknown): boolean {
  let cursor: unknown = error;
  while (typeof cursor === 'object' && cursor !== null) {
    if ((cursor as { code?: unknown }).code === '23505'
      && (cursor as { constraint?: unknown }).constraint === 'user_email_unique') return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}

/** The business whose host the link was opened on, or null off a tenant host. */
async function linkBusiness(request: Pick<AdminRequest, 'headers'>) {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  return host.kind === 'tenant' ? resolveBusinessId(host.subdomain) : null;
}

/**
 * The new address a live link would set, and nothing else, so the person sees
 * where their sign-in is going before entering a password (ADR 0052): a
 * forwarded link for a mistyped address shows that address.
 */
export async function readOwnerEmailChangeAddress(request: Pick<AdminRequest, 'headers'>, input: unknown):
  Promise<{ email: string } | { error: 'invalid_link' }> {
  const parsed = addressInput.safeParse(input);
  const businessId = parsed.success ? await linkBusiness(request) : null;
  if (!parsed.success || !businessId) return { error: 'invalid_link' };
  const [change] = await withTenantContext(businessId, (tx) => tx.select({ email: ownerEmailChange.email })
    .from(ownerEmailChange)
    .where(and(eq(ownerEmailChange.tokenHash, hashToken(parsed.data.token)), gt(ownerEmailChange.expiresAt, new Date()))));
  return change ? { email: change.email } : { error: 'invalid_link' };
}

/**
 * Applies a change from its mailed link on the tenant host, signed in or not
 * (ADR 0052). The token proves the new mailbox; the account's current password
 * proves its holder, so a mistyped address cannot take the account. A wrong
 * password changes nothing but the link's count, and the fifth spends the link.
 * Otherwise one transaction spends the link, rechecks the change, switches
 * `user.email`, ends every session, voids password-reset tokens and queues the
 * notice to the old address.
 */
export async function confirmOwnerEmailChange(request: Pick<AdminRequest, 'headers'>, input: unknown):
  Promise<{ ok: true } | { error: 'invalid_link' | 'invalid_credentials' | 'email_taken' }> {
  const invalid = { error: 'invalid_link' as const };
  const parsed = confirmationInput.safeParse(input);
  const businessId = parsed.success ? await linkBusiness(request) : null;
  if (!parsed.success || !businessId) return invalid;
  const tokenHash = hashToken(parsed.data.token);

  try {
    return await withTenantContext(businessId, async (tx) => {
      const live = and(eq(ownerEmailChange.tokenHash, tokenHash), gt(ownerEmailChange.expiresAt, new Date()));
      const [candidate] = await tx.select({ userId: ownerEmailChange.userId }).from(ownerEmailChange).where(live);
      if (!candidate) return invalid;
      // User before the change row, matching request, delivery and password reset.
      const [account] = await tx.select({
        id: user.id, email: user.email, passwordHash: user.passwordHash, isPlatformAdmin: user.isPlatformAdmin, locale: user.locale,
      }).from(user).where(eq(user.id, candidate.userId)).for('update');
      if (!account || account.isPlatformAdmin) return invalid;
      if (!account.passwordHash || !await verifyPassword(parsed.data.password, account.passwordHash)) {
        // Counted on the link, so its holder cannot spread guesses across clients beyond the limit.
        const [counted] = await tx.update(ownerEmailChange)
          .set({ failedAttempts: sql`${ownerEmailChange.failedAttempts} + 1` })
          .where(and(live, eq(ownerEmailChange.userId, account.id)))
          .returning({ id: ownerEmailChange.id, failedAttempts: ownerEmailChange.failedAttempts });
        if (!counted) return invalid;
        if (counted.failedAttempts < MAX_WRONG_PASSWORDS) return { error: 'invalid_credentials' as const };
        await tx.delete(ownerEmailChange).where(eq(ownerEmailChange.id, counted.id));
        return invalid;
      }

      // Spent from here on, whatever follows: a refused change is not left to be retried.
      const [change] = await tx.delete(ownerEmailChange)
        .where(and(live, eq(ownerEmailChange.userId, account.id)))
        .returning();
      if (!change) return invalid;
      const refusal = await emailChangeRefusal(tx, change);
      if (refusal) return { error: refusal };

      // A racing confirmation for another account to this address fails on `user_email_unique`.
      await tx.update(user).set({ email: change.email, googleSub: null, updatedAt: new Date() }).where(eq(user.id, account.id));
      await tx.delete(session).where(eq(session.userId, account.id));
      await tx.delete(passwordResetToken).where(eq(passwordResetToken.userId, account.id));
      await enqueueEmailChange(tx, { kind: 'notice', email: account.email, locale: account.locale === 'en' ? 'en' : 'et' });
      return { ok: true as const };
    });
  } catch (error) {
    if (isEmailConflict(error)) return { error: 'email_taken' };
    throw error;
  }
}
