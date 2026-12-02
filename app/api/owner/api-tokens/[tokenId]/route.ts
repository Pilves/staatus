import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { revokeApiToken } from '@/lib/auth/api-token';
import { ownerAccess } from '@/lib/auth/owner-access';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/** Revokes one token: the row stays, `revoked_at` is set, and the next bearer call with it is refused. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ tokenId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    const { tokenId } = await params;
    const result = await revokeApiToken(access.businessId, tokenId);
    return 'record' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerApiTokenWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
