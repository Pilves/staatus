import type { NextRequest } from 'next/server';
import { setBusinessRegion } from '@/lib/admin/region';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function POST(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { businessId } = await params;
    const result = await setBusinessRegion(request, businessId, body.data);
    if ('business' in result) return authJson(result);

    const status = {
      invalid_business_id: 400,
      invalid_request: 400,
      unknown_jurisdiction: 400,
      invalid_time_zone: 400,
      not_found: 404,
      unauthorized: 401,
      forbidden: 403,
    }[result.error];
    return authJson({ error: result.error }, status);
  } catch {
    logAdminFailure('regionSet');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
