import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { mintFeedLink, revokeFeedLinks } from '@/modules/scheduling/server/calendar/feed';

/**
 * POST mints a new private .ics link for the signed-in employee and answers its
 * token once; DELETE turns every link off (ADR 0031). The page builds the
 * device-specific subscribe URL from the token.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await mintFeedLink(request);
    return 'token' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await revokeFeedLinks(request);
    return 'ok' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeePreferenceWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
