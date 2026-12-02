import type { NextRequest } from 'next/server';
import { withTenantContext } from '@/db/client';
import { revokeGrantsOfUser } from '@/lib/auth/agent-token';
import { employeeAccess } from '@/lib/auth/employee-access';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Disconnect every AI app the person connected in this business (ADR 0069). */
export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return authJson({ error: access.error }, access.error === 'unauthorized' ? 401 : access.error === 'not_found' ? 404 : 403);
    await withTenantContext(access.businessId, (tx) => revokeGrantsOfUser(tx, access.businessId, access.userId));
    return authJson({ ok: true });
  } catch {
    logAdminFailure('employeeAgentRevoke');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
