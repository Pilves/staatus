import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { updateRole, removeRole } from '@/lib/people/roles';
import { apiError } from '@/lib/http/owner';
import { staffingRoleReferences } from '@/modules/scheduling/server/role-references';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ roleId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { roleId } = await params;
    const result = await updateRole(request, roleId, body.data);
    return 'role' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerRoleWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ roleId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { roleId } = await params;
    const result = await removeRole(request, roleId, staffingRoleReferences);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error, 'counts' in result ? { counts: result.counts } : undefined);
  } catch {
    logAdminFailure('ownerRoleWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
