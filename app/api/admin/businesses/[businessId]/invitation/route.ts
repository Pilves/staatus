import type { NextRequest } from 'next/server';
import { requestOwnerInvitation } from '@/lib/admin/owner-invitations';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function POST(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { businessId } = await params;
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const result = await requestOwnerInvitation(request, businessId, body.data, locale);
    if (!result.error) return authJson(result, 202);

    const status = {
      invalid_business_id: 400,
      invalid_request: 400,
      not_found: 404,
      unauthorized: 401,
      forbidden: 403,
      owner_exists: 409,
      account_ineligible: 409,
      membership_exists: 409,
    }[result.error];
    return authJson({ error: result.error }, status);
  } catch {
    logAdminFailure('ownerInvitationRequest');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
