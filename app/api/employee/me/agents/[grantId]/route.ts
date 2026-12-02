import type { NextRequest } from 'next/server';
import { revokeAgentGrant } from '@/lib/auth/agent-token';
import { employeeAccess } from '@/lib/auth/employee-access';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Disconnect one AI app (ADR 0069). Always allowed, whatever the business's modules or settings. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ grantId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return authJson({ error: access.error }, access.error === 'unauthorized' ? 401 : access.error === 'not_found' ? 404 : 403);
    const result = await revokeAgentGrant(access, (await params).grantId);
    return 'error' in result ? authJson(result, 404) : authJson(result);
  } catch {
    logAdminFailure('employeeAgentRevoke');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
