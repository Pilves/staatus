import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { createMessage } from '@/modules/scheduling/server/messages';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createMessage(request, body.data);
    return 'error' in result ? apiError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerMessageWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
