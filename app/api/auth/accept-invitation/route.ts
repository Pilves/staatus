import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { acceptOwnerInvitation } from '@/lib/admin/owner-invitations';
import { resolveAuthHost } from '@/lib/auth/access';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { isValidPassword } from '@/lib/auth/password';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { acceptEmployeeInvitation } from '@/lib/people/employee-invitations';

const acceptanceSchema = z.object({
  token: z.string().max(256),
  password: z.string().refine(isValidPassword),
  // Onboarding must show the privacy notice (§2.5), so acknowledging it is a
  // precondition of the account existing, not an optional extra.
  privacyAccepted: z.literal(true),
  // Which invitation the token belongs to. The two live in different tables and
  // answer `invalid_invitation` identically, so the discriminator only picks the
  // lookup; it grants nothing a caller could not ask for anyway.
  kind: z.enum(['owner', 'employee']).default('owner'),
}).strict();

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'accept-invitation');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const parsed = acceptanceSchema.safeParse(body.data);
    if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);

    const host = await resolveAuthHost(request);
    if (host?.kind !== 'tenant') return authJson({ error: 'not_found' }, 404);
    const { kind, ...acceptance } = parsed.data;
    const result = kind === 'employee'
      ? await acceptEmployeeInvitation(request, acceptance)
      : await acceptOwnerInvitation(request, acceptance);
    return authJson(result, 'error' in result ? 400 : 200);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
