import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { createShift } from '@/modules/scheduling/server/draft';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest, { params }: { params: Promise<{ periodId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { periodId } = await params;
    const result = await createShift(request, periodId, body.data);
    return 'shift' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
