import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db, withTenantContext } from '../../db/client';
import { business, membership, user, workspaceSignup } from '../../db/schema';
import { validateBusinessInput } from '../admin/input';
import { enqueueJob } from '../jobs/enqueue';
import { OWNER_INVITATION_QUEUE } from '../jobs/owner-invitation';
import type { SiteLocale } from '../site';
import { invitationDigest } from './owner-invitation-state';
import { hashPassword, verifyPassword } from './password';

const LINK_LIFETIME = 24 * 60 * 60 * 1000;
const MAIL_COOLDOWN = 5 * 60 * 1000;

/** Global, pre-tenant state. A pending email cannot reserve an address or create an identity. */
export async function beginWorkspaceSignup(input: { name: string; subdomain: string; email: string; locale: SiteLocale }) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [taken] = await tx.select({ id: business.id }).from(business).where(eq(business.subdomain, input.subdomain));
    if (taken) return { error: 'subdomain_unavailable' as const };

    // Serialize the mailbox allowance across processes, including simultaneous requests for different addresses.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'signup:' + input.email}, 0))`);
    const [recent] = await tx.select({ id: workspaceSignup.id }).from(workspaceSignup)
      .where(and(eq(workspaceSignup.email, input.email), gt(workspaceSignup.createdAt, new Date(now.getTime() - MAIL_COOLDOWN)))).limit(1);
    if (recent) return { ok: true as const };
    const [signup] = await tx.insert(workspaceSignup).values({
      email: input.email, businessName: input.name, subdomain: input.subdomain, expiresAt: new Date(now.getTime() + LINK_LIFETIME),
    }).returning({ id: workspaceSignup.id });
    await enqueueJob(tx, OWNER_INVITATION_QUEUE, { signupId: signup.id, locale: input.locale });
    return { ok: true as const };
  });
}

export async function prepareWorkspaceSignupDelivery(signupId: string) {
  const token = randomBytes(32).toString('base64url');
  const [signup] = await db.update(workspaceSignup).set({ tokenHash: invitationDigest(token) })
    .where(and(eq(workspaceSignup.id, signupId), gt(workspaceSignup.expiresAt, new Date())))
    .returning({ email: workspaceSignup.email, name: workspaceSignup.businessName, subdomain: workspaceSignup.subdomain });
  return signup ? { ...signup, token } : null;
}

type Refusal = 'invalid_link' | 'invalid_credentials' | 'subdomain_unavailable';
export async function completeWorkspaceSignup(token: string, password: string): Promise<{ subdomain: string } | { error: Refusal }> {
  const businessId = randomUUID();
  const refused = new Error('registration_refused');
  let error: Refusal = 'invalid_link';
  try {
    return await withTenantContext(businessId, async (tx) => {
      const now = new Date();
      const [signup] = await tx.select().from(workspaceSignup)
        .where(and(eq(workspaceSignup.tokenHash, invitationDigest(token)), gt(workspaceSignup.expiresAt, now))).for('update');
      if (!signup || signup.expiresAt.getTime() <= Date.now()) throw refused;
      const parsed = validateBusinessInput({ name: signup.businessName, subdomain: signup.subdomain });
      if (parsed.error) throw refused;
      const [account] = await tx.select({ id: user.id, passwordHash: user.passwordHash, admin: user.isPlatformAdmin, privacy: user.privacyNoticeAcceptedAt })
        .from(user).where(eq(user.email, signup.email)).for('update');
      if (account?.admin) throw refused;
      let userId: string;
      if (account) {
        if (!account.passwordHash || !await verifyPassword(password, account.passwordHash)) {
          error = 'invalid_credentials';
          throw refused;
        }
        userId = account.id;
        if (!account.privacy) await tx.update(user).set({ privacyNoticeAcceptedAt: now }).where(eq(user.id, account.id));
      } else {
        const [created] = await tx.insert(user).values({
          email: signup.email, passwordHash: await hashPassword(password), privacyNoticeAcceptedAt: now,
        }).onConflictDoNothing({ target: user.email }).returning({ id: user.id });
        // A concurrent account creator won. Retry with the established account's password.
        if (!created) { error = 'invalid_credentials'; throw refused; }
        userId = created.id;
      }
      const [workspace] = await tx.insert(business).values({ id: businessId, ...parsed.data })
        .onConflictDoNothing({ target: business.subdomain }).returning({ subdomain: business.subdomain });
      if (!workspace) { error = 'subdomain_unavailable'; throw refused; }
      await tx.insert(membership).values({ businessId, userId, role: 'owner' });
      if (signup.expiresAt.getTime() <= Date.now()) throw refused;
      await tx.delete(workspaceSignup).where(eq(workspaceSignup.id, signup.id));
      return workspace;
    });
  } catch (caught) {
    if (caught === refused) return { error };
    throw caught;
  }
}
