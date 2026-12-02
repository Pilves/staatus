import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { cancelLeaveRequest } from '@/modules/scheduling/server/leave';
import { apiError } from '@/lib/http/owner';

/** Withdraws the employee's own request; the linked exception cascades away. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ leaveRequestId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { leaveRequestId } = await params;
    const result = await cancelLeaveRequest(request, leaveRequestId);
    return 'request' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeLeaveWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
