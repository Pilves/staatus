import type { NextRequest } from 'next/server';
import { setPayRate } from '@/modules/scheduling/server/payroll/pay-terms';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/** Body `{ employeeId?, roleId?, rate: string | null, per?: 'hour' | 'month', from?: 'YYYY-MM-DD' }`, one rate or salary dated from a day (ADR 0044, 0046); owner only. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setPayRate(request, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerPayrollWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
