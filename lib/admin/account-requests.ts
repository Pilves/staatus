import 'next/dist/compiled/server-only';
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, withTenantContext } from '../../db/client';
import { business, demoRequest } from '../../db/schema';
import { sessionCookieName } from '../auth/http';
import { validateSession } from '../auth/session';
import { adminAccessError, type AdminRequest } from './businesses';
import { validateBusinessInput } from './input';
import { createOwnerInvitation } from './owner-invitations';

export const ROSTER_SIZES = ['1-5', '6-15', '16-40', '40+'] as const;
export const REQUEST_STATUSES = ['new', 'approved', 'declined'] as const;
export type RequestStatus = typeof REQUEST_STATUSES[number];

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Extra contact and roster fields remain valid for older forms, but signup no longer collects them. */
export const accountRequestInput = z.object({
  business: z.string().trim().min(1).max(200),
  contactName: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().toLowerCase().email().max(320),
  phone: z.string().trim().max(40).regex(/^\+?[0-9 ()-]{5,40}$/).optional().or(z.literal('')),
  subdomain: z.string().trim().toLowerCase().max(63),
  rosterSize: z.enum(ROSTER_SIZES).optional(),
  message: z.string().trim().max(1000).optional(),
  // Honeypot: the form renders it hidden and empty; a bot fills it.
  website: z.string().max(200).optional(),
  // The page's language, which its path decides; the cookie may say otherwise.
  locale: z.enum(['en', 'et']).optional(),
}).strict();

/**
 * Whether a tenant could be created at this address now: the same syntax and
 * reserved-label rules as the admin form, and no business holding it. The
 * public check answers with this boolean only, never why.
 */
export async function subdomainAvailable(subdomain: string): Promise<boolean> {
  const parsed = validateBusinessInput({ name: 'x', subdomain });
  if (parsed.error) return false;
  // `business` is the global tenant root without RLS, like subdomain resolution.
  const [taken] = await db.select({ id: business.id }).from(business)
    .where(eq(business.subdomain, parsed.data.subdomain)).limit(1);
  return !taken;
}

export type AccountRequestItem = {
  id: string; businessName: string; contactName: string | null; email: string; phone: string | null;
  desiredSubdomain: string | null; rosterSize: string; message: string | null; locale: string;
  status: RequestStatus; createdAt: Date; handledAt: Date | null; businessId: string | null;
};

export async function listAccountRequests(request: AdminRequest, status: RequestStatus | null): Promise<AccountRequestItem[] | null> {
  if (await adminAccessError(request)) return null;
  const rows = await db.select().from(demoRequest)
    .where(status ? eq(demoRequest.status, status) : undefined)
    .orderBy(desc(demoRequest.createdAt)).limit(200);
  return rows.map((row) => ({ ...row, status: row.status as RequestStatus }));
}

type HandleError = 'unauthorized' | 'forbidden' | 'not_found' | 'invalid_request' | 'already_handled'
  | 'invalid_name' | 'invalid_subdomain' | 'reserved_subdomain' | 'subdomain_taken' | 'account_ineligible';

/**
 * Creates the business, invites the requester as its owner and marks the request approved, all in one
 * transaction: any refusal rolls every part back. The invitation email is
 * queued in that transaction and sent by the worker.
 */
export async function approveAccountRequest(request: AdminRequest, requestId: string, input: unknown):
  Promise<{ business: { id: string; name: string; subdomain: string } } | { error: HandleError }> {
  const accessError = await adminAccessError(request);
  if (accessError) return { error: accessError };
  const token = request.cookies.get(sessionCookieName())?.value;
  const admin = token ? await validateSession(token) : null;
  if (!admin) return { error: 'unauthorized' };
  if (!uuidPattern.test(requestId)) return { error: 'not_found' };
  const parsed = validateBusinessInput(input);
  if (parsed.error) return { error: parsed.error };
  const data = parsed.data;
  const businessId = randomUUID();
  const rollback = new Error('rollback');
  let refusal: HandleError | null = null;

  try {
    return await withTenantContext(businessId, async (tx) => {
      const [row] = await tx.select().from(demoRequest).where(eq(demoRequest.id, requestId)).for('update');
      if (!row) return { error: 'not_found' as const };
      if (row.status !== 'new') return { error: 'already_handled' as const };
      const [created] = await tx.insert(business).values({ id: businessId, ...data })
        .onConflictDoNothing({ target: business.subdomain })
        .returning({ id: business.id, name: business.name, subdomain: business.subdomain });
      if (!created) return { error: 'subdomain_taken' as const };
      const invited = await createOwnerInvitation(tx, businessId, row.email, admin.id, row.locale === 'et' ? 'et' : 'en');
      if (invited.error) {
        // The business insert above must not survive a refused invitation.
        refusal = invited.error;
        throw rollback;
      }
      await tx.update(demoRequest).set({ status: 'approved', handledAt: new Date(), businessId })
        .where(eq(demoRequest.id, requestId));
      return { business: created };
    });
  } catch (error) {
    if (error === rollback && refusal) return { error: refusal };
    throw error;
  }
}

export async function declineAccountRequest(request: AdminRequest, requestId: string): Promise<{ ok: true } | { error: HandleError }> {
  const accessError = await adminAccessError(request);
  if (accessError) return { error: accessError };
  if (!uuidPattern.test(requestId)) return { error: 'not_found' };
  const [updated] = await db.update(demoRequest).set({ status: 'declined', handledAt: new Date() })
    .where(and(eq(demoRequest.id, requestId), eq(demoRequest.status, 'new')))
    .returning({ id: demoRequest.id });
  if (updated) return { ok: true };
  const [exists] = await db.select({ id: demoRequest.id }).from(demoRequest).where(eq(demoRequest.id, requestId));
  return { error: exists ? 'already_handled' : 'not_found' };
}
