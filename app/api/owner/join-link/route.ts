import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { closeJoinLink, openJoinLink } from '@/lib/people/join-link';

// POST turns the join link on or resets it and answers with the token, once;
// DELETE turns it off. Owner only (ADR 0060).
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await openJoinLink(request);
    return 'link' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await closeJoinLink(request);
    return 'ok' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
