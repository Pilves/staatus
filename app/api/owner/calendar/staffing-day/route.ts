import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { changeStaffingDay } from '@/modules/scheduling/server/staffing-day';

async function write(request: NextRequest, reset: boolean) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request, 256 * 1024);
    if ('error' in body) return body.error;
    const result = await changeStaffingDay(request, body.data, reset);
    return 'error' in result ? apiError(result.error ?? 'invalid_request') : authJson(result);
  } catch {
    logAdminFailure('ownerShiftWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
export const PATCH = (request: NextRequest) => write(request, false);
export const DELETE = (request: NextRequest) => write(request, true);
