import type { NextRequest } from 'next/server';
import { OAUTH_SCOPES, oauthUrls } from '@/lib/auth/oauth';
import { oauthJson, oauthPreflight, oauthTenant } from '@/lib/auth/oauth-http';

/** RFC 9728 metadata for `/api/mcp/me`, at the bare path and with the resource path appended. */
export async function GET(request: NextRequest) {
  const tenant = await oauthTenant(request);
  if ('response' in tenant) return tenant.response;
  const urls = oauthUrls(tenant.host);
  return oauthJson({
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: OAUTH_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'Staatus',
  });
}

export const OPTIONS = oauthPreflight;
