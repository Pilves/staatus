import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { NextRequest, NextResponse } from 'next/server';
import { db } from '../../db/client';
import type { Tx } from '../../db/tx';
import { session, user } from '../../db/schema';
import { sessionCookieName, setSessionCookie } from './http';
import { oncePerRender, type RenderRequest } from './render-scope';

export function isValidToken(token: string): boolean {
  return typeof token === 'string' && token.length === 43 && /^[A-Za-z0-9_-]+$/.test(token);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function insertSession(userId: string, executor: Pick<typeof db, 'insert'>) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await executor.insert(session).values({ tokenHash: hashToken(token), userId, expiresAt });

  return { token, expiresAt };
}

export async function createSession(userId: string, executor: Pick<typeof db, 'insert'> = db) {
  return insertSession(userId, executor);
}

export async function createPasswordSession(userId: string, verifiedPasswordHash: string) {
  return db.transaction(async (tx) => {
    // Reset takes the same lock before changing credentials or revoking sessions.
    const [account] = await tx.select({ passwordHash: user.passwordHash })
      .from(user)
      .where(eq(user.id, userId))
      .for('update');
    if (!account?.passwordHash || account.passwordHash !== verifiedPasswordHash) return null;

    return insertSession(userId, tx);
  });
}

export async function validateSession(token: string) {
  if (!isValidToken(token)) return null;

  const [identity] = await db
    .select({ id: user.id, email: user.email, isPlatformAdmin: user.isPlatformAdmin })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(and(eq(session.tokenHash, hashToken(token)), gt(session.expiresAt, new Date())))
    .limit(1);

  return identity ?? null;
}

/** Who `request`'s cookie signs in, read once when `request` belongs to a render. */
export async function requestIdentity(request: RenderRequest) {
  const token = request.cookies.get(sessionCookieName())?.value;
  return token ? oncePerRender(request, 'session', () => validateSession(token)) : null;
}

export async function revokeSession(token: string): Promise<void> {
  if (!isValidToken(token)) return;

  await db.delete(session).where(eq(session.tokenHash, hashToken(token)));
}

/** Signs the browser behind `request` out: its session row goes and `response` clears the cookie. */
export async function endBrowserSession(request: NextRequest, response: NextResponse): Promise<void> {
  const token = request.cookies.get(sessionCookieName())?.value;
  if (token) await revokeSession(token);
  setSessionCookie(response, '', new Date(0));
}

/** Serialize credential creation and account-wide sign-out, then recheck the authorizing session. */
export async function lockBrowserSession(tx: Tx, userId: string, tokenHash: string) {
  const [account] = await tx.select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin }).from(user).where(eq(user.id, userId)).for('update');
  const [live] = await tx.select({ id: session.userId }).from(session).where(and(
    eq(session.userId, userId), eq(session.tokenHash, tokenHash), gt(session.expiresAt, sql`clock_timestamp()`),
  )).for('share');
  return live ? account : null;
}

export async function revokeUserSessions(userId: string, executor: Pick<typeof db, 'delete'> = db): Promise<void> {
  await executor.delete(session).where(eq(session.userId, userId));
}
