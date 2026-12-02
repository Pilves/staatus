import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { db } from '@/db/client';
import { user } from '@/db/schema';
import { authorizeIdentity, resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson, setSessionCookie } from '@/lib/auth/http';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { checkLoginRateLimit, loginSucceeded, loginUnjudged } from '@/lib/auth/rate-limit';
import { createPasswordSession } from '@/lib/auth/session';

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().max(320).email(),
  password: z.string().refine((value) => Buffer.byteLength(value, 'utf8') <= 72),
});

let dummyPasswordHash: Promise<string> | undefined;

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  let counted: string | undefined;
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = credentialsSchema.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);

    const limit = checkLoginRateLimit(request, parsed.data.email);
    if (!limit.allowed) {
      // Which lock and for how long, so the form can say so (ADR 0040). The
      // address lock answers the same whether or not an account holds it.
      const response = authJson({ error: 'rate_limited', lock: limit.lock, retryAfter: limit.retryAfter }, 429);
      response.headers.set('Retry-After', String(limit.retryAfter));
      return response;
    }
    counted = parsed.data.email;

    // Every `invalid_credentials` below stays counted as the failure the check
    // recorded, including a right password on a host the account has no
    // membership in: if only wrong passwords counted, the lock itself would
    // tell a guesser which was right.
    const refuse = () => authJson({ error: 'invalid_credentials' }, 401);

    const host = await resolveAuthHost(request);
    if (!host) return authJson({ error: 'not_found' }, 404);

    const [account] = await db
      .select({
        id: user.id,
        email: user.email,
        isPlatformAdmin: user.isPlatformAdmin,
        passwordHash: user.passwordHash,
      })
      .from(user)
      .where(eq(user.email, parsed.data.email))
      .limit(1);

    const passwordHash = account?.passwordHash ?? await (
      dummyPasswordHash ??= hashPassword(randomBytes(32).toString('base64url'))
    );
    const passwordMatches = await verifyPassword(parsed.data.password, passwordHash);
    if (!account?.passwordHash || !passwordMatches) return refuse();

    const identity = { id: account.id, email: account.email, isPlatformAdmin: account.isPlatformAdmin };
    const access = await authorizeIdentity(identity, host);
    if (!access) return refuse();

    const session = await createPasswordSession(identity.id, account.passwordHash);
    if (!session) return refuse();
    loginSucceeded(request, parsed.data.email);
    const response = authJson({ user: identity, access });
    setSessionCookie(response, session.token, session.expiresAt);
    return response;
  } catch {
    if (counted) loginUnjudged(request, counted);
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
