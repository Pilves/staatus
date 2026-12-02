import { eq, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { user } from '../../db/schema';
import type { Tx } from '../../db/tx';
import type { GoogleIdentity } from './google';

const GMAIL_DOMAINS = ['gmail.com', 'googlemail.com'];

/**
 * Whether a stored address is the same mailbox as the verified Google email.
 * Gmail ignores dots in the local part and treats googlemail.com as gmail.com,
 * so an invite typed without the dots reaches the same person Google later
 * reports with them. Only dots and the domain alias: a `+tag` stays significant,
 * and every other domain, Workspace included, is matched exactly.
 */
export function sameMailbox(column: PgColumn, email: string): SQL {
  const at = email.lastIndexOf('@');
  if (!GMAIL_DOMAINS.includes(email.slice(at + 1))) return eq(column, email);

  const local = email.slice(0, at).replaceAll('.', '');
  return sql`(split_part(${column}, '@', 2) in ('gmail.com', 'googlemail.com')
    and replace(split_part(${column}, '@', 1), '.', '') = ${local})`;
}

/** `sameMailbox` for two addresses in hand: equal results are the same mailbox. */
export function mailbox(email: string): string {
  const at = email.lastIndexOf('@');
  if (!GMAIL_DOMAINS.includes(email.slice(at + 1))) return email;
  return `${email.slice(0, at).replaceAll('.', '')}@gmail.com`;
}

/**
 * The login a verified Google identity accepts an invitation to `invitedEmail`
 * as (ADR 0063), inside the acceptance's own transaction. Google is the proof
 * the password is on the password path:
 * - a login already linked to this Google account, if it holds the invited
 *   mailbox, whatever Google now reports as its address;
 * - otherwise, when Google's verified address is the invited mailbox, the one
 *   login holding it, linked here if it has no Google account yet;
 * - otherwise, with no login for the mailbox at all, a new one: linked, no
 *   password, privacy notice acknowledged on the page that started this.
 * Anything else — the mailbox's login is linked to another Google account,
 * two logins hold it, or this Google account belongs to another address's
 * login — is `mismatch`, decided before anything is written. Null means a
 * concurrent registration took the address or the Google account first.
 */
export async function googleInvitationAccount(tx: Tx, invitedEmail: string, { sub, email }: GoogleIdentity):
  Promise<{ id: string; isPlatformAdmin: boolean } | 'mismatch' | null> {
  // One statement and one order for every row this can touch, like the user
  // lock the password path takes on the invited address.
  const rows = await tx.select({
    id: user.id, googleSub: user.googleSub, isPlatformAdmin: user.isPlatformAdmin,
    privacyNoticeAcceptedAt: user.privacyNoticeAcceptedAt,
    holdsInvited: sql<boolean>`${sameMailbox(user.email, invitedEmail)}`,
  }).from(user).where(or(eq(user.googleSub, sub), sameMailbox(user.email, invitedEmail)))
    .orderBy(user.id).for('update');
  const now = new Date();

  const linked = rows.find((row) => row.googleSub === sub);
  const holders = rows.filter((row) => row.holdsInvited);
  let account = linked;
  if (linked && !linked.holdsInvited) return 'mismatch';
  if (!linked) {
    if (mailbox(email) !== mailbox(invitedEmail) || holders.length > 1 || holders[0]?.googleSub) return 'mismatch';
    account = holders[0];
    if (account) await tx.update(user).set({ googleSub: sub, updatedAt: now }).where(eq(user.id, account.id));
  }

  if (!account) {
    const [created] = await tx.insert(user)
      .values({ email: invitedEmail, googleSub: sub, privacyNoticeAcceptedAt: now })
      .onConflictDoNothing().returning({ id: user.id, isPlatformAdmin: user.isPlatformAdmin });
    return created ?? null;
  }
  // Article 13 transparency, as on the password path: the notice was shown on the invitation page.
  if (!account.privacyNoticeAcceptedAt) {
    await tx.update(user).set({ privacyNoticeAcceptedAt: now }).where(eq(user.id, account.id));
  }
  return { id: account.id, isPlatformAdmin: account.isPlatformAdmin };
}
