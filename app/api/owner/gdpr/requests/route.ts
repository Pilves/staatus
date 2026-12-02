import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { createErasureRequest, listErasureRequests } from '@/lib/gdpr/requests';
import { apiError } from '@/lib/http/owner';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listErasureRequests(request);
    return 'requests' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerGdprRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createErasureRequest(request, body.data);
    return 'request' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerGdprWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
