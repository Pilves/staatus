import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { replaceAvailabilityTemplate } from '@/modules/scheduling/server/availability';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { employeeId } = await params;
    const result = await replaceAvailabilityTemplate(request, employeeId, body.data);
    return 'availability' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerAvailabilityWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
