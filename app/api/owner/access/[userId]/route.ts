import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { removeAccess } from '@/lib/people/managers';

/** Ends the access of someone who has no person record in the business. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { userId } = await params;
    const result = await removeAccess(request, userId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error);
  } catch {
    logAdminFailure('ownerManagerWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
