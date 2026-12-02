import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { updateLocation, removeLocation } from '@/lib/people/locations';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest, { params }: { params: Promise<{ locationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { locationId } = await params;
    const result = await updateLocation(request, locationId, body.data);
    return 'location' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLocationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ locationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { locationId } = await params;
    const result = await updateLocation(request, locationId, body.data);
    return 'location' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLocationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ locationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { locationId } = await params;
    const result = await removeLocation(request, locationId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error, 'counts' in result ? { counts: result.counts } : undefined);
  } catch {
    logAdminFailure('ownerLocationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
