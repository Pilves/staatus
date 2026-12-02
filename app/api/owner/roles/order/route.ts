import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { reorderRoles } from '@/lib/people/roles';

export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request, 40_000);
    if ('error' in body) return body.error;
    const result = await reorderRoles(request, body.data);
    return 'ok' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerRoleWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
