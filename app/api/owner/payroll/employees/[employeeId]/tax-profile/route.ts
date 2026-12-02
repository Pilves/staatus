import type { NextRequest } from 'next/server';
import { setTaxProfile } from '@/modules/scheduling/server/payroll/net/operations';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/**
 * Body `{ profile: <the business jurisdiction's tax settings> | null }`; null
 * removes them. Owner only (ADR 0034).
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setTaxProfile(request, (await params).employeeId, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerPayrollWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
