import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { publishPeriod } from '@/modules/scheduling/server/publish';
import { apiError } from '@/lib/http/owner';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId } = await params;
    const result = await publishPeriod(request, periodId);
    return 'period' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerPublishWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
