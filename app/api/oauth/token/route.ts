import type { NextRequest } from 'next/server';
import { exchangeToken } from '@/lib/auth/oauth';
import { oauthJson, oauthPreflight, oauthTenant } from '@/lib/auth/oauth-http';
import { logAdminFailure } from '@/lib/logging';

/**
 * The token endpoint: a code with its PKCE verifier, or a refresh token, for
 * a new pair. Form-encoded, as RFC 6749 §3.2 requires. No rate limit by
 * address: every connector platform calls from shared ones, and the secrets
 * presented here are 256 bits.
 */
export async function POST(request: NextRequest) {
  const tenant = await oauthTenant(request);
  if ('response' in tenant) return tenant.response;
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    return oauthJson({ error: 'invalid_request' }, 400);
  }
  try {
    const form = new URLSearchParams(await request.text());
    const result = await exchangeToken(tenant.businessId, tenant.host, form);
    if ('error' in result) return oauthJson(result, result.error === 'invalid_client' ? 401 : 400);
    return oauthJson(result);
  } catch {
    logAdminFailure('oauthToken');
    return oauthJson({ error: 'server_error' }, 503);
  }
}

export const OPTIONS = oauthPreflight;
