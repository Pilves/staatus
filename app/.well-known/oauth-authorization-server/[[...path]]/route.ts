import type { NextRequest } from 'next/server';
import { OAUTH_SCOPES, oauthUrls } from '@/lib/auth/oauth';
import { oauthJson, oauthPreflight, oauthTenant } from '@/lib/auth/oauth-http';

/** RFC 8414 metadata: the tenant host is the authorization server for its own employee MCP server. */
export async function GET(request: NextRequest) {
  const tenant = await oauthTenant(request);
  if ('response' in tenant) return tenant.response;
  const urls = oauthUrls(tenant.host);
  return oauthJson({
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    scopes_supported: OAUTH_SCOPES,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
}

export const OPTIONS = oauthPreflight;
