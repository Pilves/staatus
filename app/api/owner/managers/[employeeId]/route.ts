import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { setManagerLocations } from '@/lib/people/managers';

/**
 * One employee's manager scope (§3.6). PUT and not POST/DELETE: promotion,
 * re-assignment and demotion are the same statement — the body is the whole
 * desired scope, and an empty list is the demotion.
 *
 * The tenant comes from `ownerAccess` inside the operation, never from the
 * body, so no caller can name the business whose managers it rewrites.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { employeeId } = await params;
    const body = await request.json().catch(() => null);
    const result = await setManagerLocations(request, employeeId, body);
    return 'manager' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerManagerWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
