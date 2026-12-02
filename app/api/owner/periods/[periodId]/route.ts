import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { deletePeriod, getPeriod } from '@/modules/scheduling/server/periods';
import { apiError } from '@/lib/http/owner';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId } = await params;
    const result = await getPeriod(request, periodId);
    return 'period' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerManagementRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId } = await params;
    const result = await deletePeriod(request, periodId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLocationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
