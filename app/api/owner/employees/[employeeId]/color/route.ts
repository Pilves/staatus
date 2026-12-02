import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { savePersonColor } from '@/modules/scheduling/server/person-color';

export async function POST(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await savePersonColor(request, (await params).employeeId, body.data);
    return 'color' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
