import type { NextRequest } from 'next/server';
import { cancelOwnerEmailChange, requestOwnerEmailChange } from '@/lib/admin/owner-email-change';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

type Context = { params: Promise<{ businessId: string; userId: string }> };

const status = {
  invalid_business_id: 400,
  invalid_request: 400,
  not_found: 404,
  unauthorized: 401,
  forbidden: 403,
  not_owner: 409,
  email_taken: 409,
  change_pending_elsewhere: 409,
} as const;

/** Requests, or resends, a change of this owner's login email (ADR 0052). */
export async function POST(request: NextRequest, { params }: Context) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { businessId, userId } = await params;
    const result = await requestOwnerEmailChange(request, businessId, userId, body.data);
    return 'change' in result ? authJson(result, 202) : authJson({ error: result.error }, status[result.error]);
  } catch {
    logAdminFailure('ownerEmailChange');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { businessId, userId } = await params;
    const result = await cancelOwnerEmailChange(request, businessId, userId);
    return 'ok' in result ? authJson(result) : authJson({ error: result.error }, status[result.error]);
  } catch {
    logAdminFailure('ownerEmailChange');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
