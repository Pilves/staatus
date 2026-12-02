import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { cancelMessage } from '@/modules/scheduling/server/messages';

/** Cancels a scheduled send; a sent message cannot be taken back. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ messageId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const { messageId } = await params;
    const result = await cancelMessage(request, messageId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error);
  } catch {
    logAdminFailure('ownerMessageWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
