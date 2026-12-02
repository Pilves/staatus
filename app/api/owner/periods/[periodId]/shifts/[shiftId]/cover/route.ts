import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { askToCover, coverCandidates } from '@/modules/scheduling/server/cover';

/** Ranked people to ask to cover this open published shift, and the requests made for it (ADR 0068). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId, shiftId } = await params;
    const result = await coverCandidates(request, periodId, shiftId);
    return 'candidates' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCoverRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Ask one person: `{ employeeId, expiresAt? }`. Fills nothing. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { periodId, shiftId } = await params;
    const result = await askToCover(request, periodId, shiftId, body.data);
    return 'cover' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCoverWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
