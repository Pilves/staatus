import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { createApiToken, listApiTokens } from '@/lib/auth/api-token';
import { ownerAccess } from '@/lib/auth/owner-access';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/**
 * The owner's API tokens (Settings "API & agents"). Cookie-only
 * like every owner route: a token cannot mint or list tokens. The plain token
 * is in the create response once and nowhere else.
 */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    return authJson({ tokens: await listApiTokens(access.businessId) });
  } catch {
    logAdminFailure('ownerApiTokenRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createApiToken(access, body.data);
    return 'token' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerApiTokenWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
