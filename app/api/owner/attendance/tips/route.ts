import type { NextRequest } from 'next/server';
import { attendanceError } from '@/modules/attendance/server/http';
import { listTipPools, saveTipPool } from '@/modules/attendance/server/tips';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Saved pools at the caller's locations, newest first, with an optional `?locationId=`. */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const locationId = request.nextUrl.searchParams.get('locationId') ?? undefined;
    const result = await listTipPools(request, { locationId });
    return 'pools' in result ? authJson(result) : attendanceError(result.error);
  } catch {
    logAdminFailure('ownerAttendanceRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/**
 * Saves a previewed split: the preview's inputs plus its `fingerprint` and the
 * browser's `idempotencyKey`. 201 for a new pool, 200 for a key already saved.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, 32_768);
    if ('error' in body) return body.error;
    const result = await saveTipPool(request, body.data);
    if ('pool' in result) return authJson({ pool: result.pool }, result.replayed ? 200 : 201);
    const { error, ...extra } = result;
    return attendanceError(error, extra);
  } catch {
    logAdminFailure('ownerTipPoolWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
