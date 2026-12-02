import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { inviteEmployee, revokeEmployeeInvitation } from '@/lib/people/employee-invitations';
import { apiError } from '@/lib/http/owner';

// POST issues or replaces the invitation, DELETE revokes the live one. Neither
// takes a body: the address is the employee's own, read inside the transaction.
export async function POST(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { employeeId } = await params;
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const result = await inviteEmployee(request, employeeId, locale);
    return 'invitation' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { employeeId } = await params;
    const result = await revokeEmployeeInvitation(request, employeeId);
    return 'invitation' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
