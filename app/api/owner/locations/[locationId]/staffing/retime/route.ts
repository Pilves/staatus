import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { applyStaffingRetime, previewStaffingRetime } from '@/modules/scheduling/server/staffing-retime';

// Moving unpublished shifts to a window's new times: `action`
// `preview` counts them, `apply` moves them.
export async function POST(request: NextRequest, { params }: { params: Promise<{ locationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { locationId } = await params;
    const { action, ...input } = (body.data ?? {}) as { action?: unknown };
    const result = action === 'apply'
      ? await applyStaffingRetime(request, locationId, input)
      : action === 'preview'
        ? await previewStaffingRetime(request, locationId, input)
        : { error: 'invalid_request' as const };
    if (!('error' in result)) return authJson(result);
    return result.error === 'calendar_busy' ? authJson(result, 409) : apiError(result.error);
  } catch {
    logAdminFailure('ownerStaffingWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
