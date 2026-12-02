import type { NextRequest } from 'next/server';
import { setNetPayEnabled } from '@/modules/scheduling/server/payroll/net/operations';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/** Body `{ enabled: boolean }`: the owner's switch for the net pay estimate (ADR 0034). */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setNetPayEnabled(request, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerPayrollWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
