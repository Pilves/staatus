import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { db } from '../../db/client';
import { passwordResetToken, session, user } from '../../db/schema';
import { hashPassword } from './password';
import { clearLoginLock } from './rate-limit';

/**
 * `email` is the address the caller will mail the link to, read before this
 * lock: an email change confirmed in between (ADR 0052) must not get a token
 * mailed to the address the account just left.
 */
export async function createPasswordResetToken(userId: string, email: string) {
  return db.transaction(async (tx) => {
    const [account] = await tx.select({ id: user.id, email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .for('update');
    if (!account || account.email !== email) return null;

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 20 * 60 * 1000);
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await tx.delete(passwordResetToken).where(eq(passwordResetToken.userId, userId));
    await tx.insert(passwordResetToken).values({ tokenHash, userId, expiresAt });

    return { token, expiresAt };
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<boolean> {
  if (typeof token !== 'string' || token.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(token)) return false;

  const passwordHash = await hashPassword(newPassword);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const email = await db.transaction(async (tx) => {
    const [candidate] = await tx.select({ userId: passwordResetToken.userId })
      .from(passwordResetToken)
      .where(eq(passwordResetToken.tokenHash, tokenHash));
    if (!candidate) return null;

    // Always lock user before token rows, matching issuance and password login.
    const [account] = await tx.select({ id: user.id, email: user.email })
      .from(user)
      .where(eq(user.id, candidate.userId))
      .for('update');
    if (!account) return null;

    const now = new Date();
    const [consumed] = await tx.delete(passwordResetToken)
      .where(and(eq(passwordResetToken.tokenHash, tokenHash), gt(passwordResetToken.expiresAt, now)))
      .returning({ userId: passwordResetToken.userId });
    if (!consumed) return null;

    await tx.update(user).set({ passwordHash, updatedAt: now }).where(eq(user.id, account.id));
    await tx.delete(session).where(eq(session.userId, account.id));
    return account.email;
  });
  if (email === null) return false;
  // After the commit: the lock goes only once the new password is in place.
  clearLoginLock(email);
  return true;
}
