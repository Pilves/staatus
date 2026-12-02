import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { saveHoursAllowance } from '@/modules/scheduling/server/hours-allowances';

export async function POST(request: NextRequest, { params }: { params: Promise<{ periodId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const { periodId } = await params;
    const result = await saveHoursAllowance(request, periodId, await request.json().catch(() => null));
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
