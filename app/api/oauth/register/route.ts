import type { NextRequest } from 'next/server';
import { registerClient } from '@/lib/auth/oauth';
import { oauthJson, oauthPreflight, oauthTenant } from '@/lib/auth/oauth-http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { logAdminFailure } from '@/lib/logging';

/**
 * RFC 7591 dynamic client registration, open as the protocol needs it to be:
 * a client is only a name and redirect URIs, and grants nothing until a
 * signed-in employee approves it. Rate-limited per caller; generously, since
 * a connector platform registers from a few shared addresses.
 */
export async function POST(request: NextRequest) {
  const tenant = await oauthTenant(request);
  if ('response' in tenant) return tenant.response;
  const limit = checkAuthRateLimit(request, 'oauth-register', 100);
  if (!limit.allowed) return oauthJson({ error: 'rate_limited' }, 429);
  try {
    const body = await request.json().catch(() => null);
    const result = await registerClient(tenant.businessId, body);
    return 'error' in result ? oauthJson(result, 400) : oauthJson(result, 201);
  } catch {
    logAdminFailure('oauthRegister');
    return oauthJson({ error: 'server_error' }, 503);
  }
}

export const OPTIONS = oauthPreflight;
