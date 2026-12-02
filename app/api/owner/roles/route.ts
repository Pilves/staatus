import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { createRole } from '@/lib/people/roles';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createRole(request, body.data);
    return 'role' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerRoleWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
