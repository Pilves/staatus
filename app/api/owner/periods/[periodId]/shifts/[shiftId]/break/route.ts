import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { setShiftBreak } from '@/modules/scheduling/server/shift-break';
import { apiError } from '@/lib/http/owner';

/** The shift panel's planned break: `{ breakMinutes }` on a draft shift. */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string; shiftId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { periodId, shiftId } = await params;
    const result = await setShiftBreak(request, periodId, shiftId, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
