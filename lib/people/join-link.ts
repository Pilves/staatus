import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { employee, joinLink, joinRequest } from '../../db/schema/index';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';
import { invitationDigest as digest } from '../auth/owner-invitation-state';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { issueEmployeeInvitation } from './employee-invitations';
import { insertEmployee } from './employees';
import { uuidPattern } from './input';
import type { Tx } from '../../db/tx';

/**
 * Invite by link (ADR 0060).
 *
 * An owner turns on one link per business and can reset or turn it off.
 * Opening it lets anyone ask to join: that writes a `join_request` and nothing
 * else — no account, membership or employee — so the person waiting is in no
 * tenant read and is sent nothing. The owner approves a request by placing the
 * person at locations and roles, which creates the employee and mails the
 * ordinary employee invitation (`issueEmployeeInvitation`); accepting that is
 * where an account is created, or an existing one proves its password. No
 * account is ever made for an address nobody has proved, because Google
 * sign-in and every later invitation match accounts by address.
 *
 * Only the token's digest is stored. The link names its business by host, so
 * the one stored digest is compared in constant time rather than looked up.
 */

/** Owner decision 2026-10-27: a link works for seven days from when it was made or reset. */
export const JOIN_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** A request nobody handled is deleted by the retention scan after this many days (§2.5). */
export const JOIN_REQUEST_DAYS = 30;
/**
 * Requests waiting at once. Far above a team joining together, and the bound on
 * what one leaked link can add to the owner's list while the per-client rate
 * limit holds each caller back.
 */
const MAX_WAITING = 100;

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const name = z.string().trim().min(1).max(100).refine((value) => !value.includes('\0'));
const joinInput = z.object({
  token: z.string(),
  firstName: name,
  lastName: name,
  email: z.string().trim().toLowerCase().max(320).email(),
}).strict();
const idList = z.array(z.string().regex(uuidPattern)).min(1).max(100).transform((ids) => [...new Set(ids)]);
const approvalInput = z.object({
  locationIds: idList,
  roleIds: idList,
  // Under 18 is the one fact with an unsafe default (§3.9a), so it is asked at
  // approval as Add person asks it; everything else waits for the person page.
  isMinor: z.boolean(),
  compulsoryEducation: z.boolean(),
}).strict().refine(({ isMinor, compulsoryEducation }) => isMinor || !compulsoryEducation);

export type JoinLinkState = { expiresAt: string; expired: boolean } | null;
export type JoinRequestItem = { id: string; firstName: string; lastName: string; email: string; createdAt: string };
type ApproveError = OwnerAccessError | 'invalid_id' | 'invalid_request' | 'unknown_location' | 'unknown_role'
  | 'email_taken' | 'erased' | 'already_linked' | 'no_email';

const invalidLink = { error: 'invalid_link' as const };

/** The business the actual host names; a forwarded tenant header is not authority. */
async function hostBusiness(request: Pick<OwnerRequest, 'headers'>): Promise<string | null> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  return host.kind === 'tenant' ? resolveBusinessId(host.subdomain) : null;
}

/**
 * Whether `token` opens this business's link now. The row is share-locked, so
 * a reset or a turn-off waits for a join in flight, and a join that waited for
 * one rereads the new digest: once a reset commits, the old token opens nothing.
 */
async function linkOpens(tx: Tx, businessId: string, token: string): Promise<boolean> {
  if (!tokenPattern.test(token)) return false;
  const [link] = await tx.select({ tokenHash: joinLink.tokenHash, expiresAt: joinLink.expiresAt })
    .from(joinLink).where(eq(joinLink.businessId, businessId)).for('share');
  if (!link) return false;
  const presented = Buffer.from(digest(token), 'hex');
  const stored = Buffer.from(link.tokenHash, 'hex');
  return presented.length === stored.length && timingSafeEqual(presented, stored)
    && link.expiresAt.getTime() > Date.now();
}

// --- The person with the link ------------------------------------------------

/** Whether the link still works, so the join page can say so before anyone types. */
export async function checkJoinLink(
  request: Pick<OwnerRequest, 'headers'>,
  input: unknown,
): Promise<{ ok: true } | { error: 'invalid_link' }> {
  const token = (input as { token?: unknown } | null)?.token;
  if (typeof token !== 'string') return invalidLink;
  const businessId = await hostBusiness(request);
  if (!businessId) return invalidLink;
  const opens = await withTenantContext(businessId, (tx) => linkOpens(tx, businessId, token));
  return opens ? { ok: true } : invalidLink;
}

/**
 * Asks to join. A repeat from an address already waiting answers the same and
 * changes nothing, so the answer never tells whether an address asked before.
 */
export async function requestToJoin(
  request: Pick<OwnerRequest, 'headers'>,
  input: unknown,
  locale: 'en' | 'et',
): Promise<{ ok: true } | { error: 'invalid_link' | 'invalid_request' | 'join_full' }> {
  const parsed = joinInput.safeParse(input);
  if (!parsed.success) return tokenPattern.test(String((input as { token?: unknown } | null)?.token)) ? { error: 'invalid_request' } : invalidLink;
  const businessId = await hostBusiness(request);
  if (!businessId) return invalidLink;
  const { token, firstName, lastName, email } = parsed.data;

  return withTenantContext(businessId, async (tx) => {
    if (!await linkOpens(tx, businessId, token)) return invalidLink;
    const [waiting] = await tx.select({ count: sql<number>`count(*)::int` }).from(joinRequest)
      .where(eq(joinRequest.businessId, businessId));
    if (waiting.count >= MAX_WAITING) return { error: 'join_full' as const };
    await tx.insert(joinRequest).values({ businessId, firstName, lastName, email, locale })
      .onConflictDoNothing({ target: [joinRequest.businessId, joinRequest.email] });
    return { ok: true as const };
  });
}

// --- The owner ---------------------------------------------------------------

export async function readJoinLink(request: OwnerRequest): Promise<{ link: JoinLinkState } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const [row] = await withTenantContext(access.businessId, (tx) => tx.select({ expiresAt: joinLink.expiresAt })
    .from(joinLink).where(eq(joinLink.businessId, access.businessId)));
  return { link: row ? { expiresAt: row.expiresAt.toISOString(), expired: row.expiresAt.getTime() <= Date.now() } : null };
}

/**
 * Turns the link on, or resets it: a new token for seven days, and the old
 * digest overwritten in the same statement. The plain token is returned once
 * and never stored, so the owner copies it now or resets again.
 */
export async function openJoinLink(request: OwnerRequest): Promise<{ link: { token: string; expiresAt: string } } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const token = randomBytes(32).toString('base64url');
  const tokenHash = digest(token);
  const expiresAt = new Date(Date.now() + JOIN_LINK_TTL_MS);
  await withTenantContext(access.businessId, (tx) => tx.insert(joinLink)
    .values({ businessId: access.businessId, tokenHash, expiresAt })
    .onConflictDoUpdate({ target: joinLink.businessId, set: { tokenHash, expiresAt } }));
  return { link: { token, expiresAt: expiresAt.toISOString() } };
}

/** Turns the link off. Requests already waiting stay for the owner to decide. */
export async function closeJoinLink(request: OwnerRequest): Promise<{ ok: true } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  await withTenantContext(access.businessId, (tx) => tx.delete(joinLink).where(eq(joinLink.businessId, access.businessId)));
  return { ok: true };
}

/** People's waiting section: the only read that shows someone who asked to join. */
export async function listJoinRequests(request: OwnerRequest): Promise<{ requests: JoinRequestItem[] } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const rows = await withTenantContext(access.businessId, (tx) => tx.select({
    id: joinRequest.id, firstName: joinRequest.firstName, lastName: joinRequest.lastName,
    email: joinRequest.email, createdAt: joinRequest.createdAt,
  }).from(joinRequest).where(eq(joinRequest.businessId, access.businessId))
    .orderBy(asc(joinRequest.createdAt), asc(joinRequest.id)));
  return { requests: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })) };
}

/**
 * Approves a request: the person is created at the chosen locations and roles,
 * invited at the address they gave, in the language they asked in, and the
 * request is gone — all in one transaction, so a refusal anywhere writes
 * nothing. Someone already on the team at that address is refused rather than
 * created twice; the owner declines the request instead.
 */
export async function approveJoinRequest(
  request: OwnerRequest,
  requestId: string,
  input: unknown,
): Promise<{ employee: { id: string } } | { error: ApproveError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };
  const parsed = approvalInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const rollback = new Error('rollback');
  let refusal: ApproveError | null = null;

  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const [pending] = await tx.select().from(joinRequest)
        .where(and(eq(joinRequest.id, requestId), eq(joinRequest.businessId, access.businessId))).for('update');
      if (!pending) return { error: 'not_found' as const };
      const [onTeam] = await tx.select({ id: employee.id }).from(employee).where(and(
        eq(employee.businessId, access.businessId), isNull(employee.erasedAt),
        sql`lower(trim(${employee.email})) = ${pending.email}`,
      )).limit(1);
      if (onTeam) return { error: 'email_taken' as const };

      // Its reference check runs before it writes, so a refusal here leaves nothing behind.
      const created = await insertEmployee(tx, access.businessId, {
        firstName: pending.firstName, lastName: pending.lastName, email: pending.email, phone: null,
        isMinor: parsed.data.isMinor, compulsoryEducation: parsed.data.compulsoryEducation, dateOfBirth: null,
        minWeeklyHours: null, maxWeeklyHours: null, summedWorkingTime: false,
        locationIds: parsed.data.locationIds, roleIds: parsed.data.roleIds,
      });
      if ('error' in created) return { error: created.error };
      const invited = await issueEmployeeInvitation(tx, access, created.employee.id, pending.locale === 'et' ? 'et' : 'en');
      if ('error' in invited) {
        // The employee insert above must not survive a refused invitation.
        refusal = invited.error;
        throw rollback;
      }
      await tx.delete(joinRequest).where(and(eq(joinRequest.id, requestId), eq(joinRequest.businessId, access.businessId)));
      return { employee: { id: created.employee.id } };
    });
  } catch (error) {
    if (error === rollback && refusal) return { error: refusal };
    throw error;
  }
}

export async function declineJoinRequest(request: OwnerRequest, requestId: string): Promise<{ ok: true } | { error: OwnerAccessError | 'invalid_id' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };
  const [removed] = await withTenantContext(access.businessId, (tx) => tx.delete(joinRequest)
    .where(and(eq(joinRequest.id, requestId), eq(joinRequest.businessId, access.businessId)))
    .returning({ id: joinRequest.id }));
  return removed ? { ok: true } : { error: 'not_found' };
}
