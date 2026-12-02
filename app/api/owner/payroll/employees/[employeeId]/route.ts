import type { NextRequest } from 'next/server';
import { setPayTerms } from '@/modules/scheduling/server/payroll/pay-terms';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/** Body `{ rate: string | null, contractWeeklyHours: number | null }`; owner only. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setPayTerms(request, (await params).employeeId, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerPayrollWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
