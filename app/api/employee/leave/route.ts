import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { listMyLeaveRequests, submitLeaveRequest } from '@/modules/scheduling/server/leave';
import { apiError } from '@/lib/http/owner';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listMyLeaveRequests(request);
    return 'requests' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeLeaveRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await submitLeaveRequest(request, body.data);
    return 'request' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('employeeLeaveWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
