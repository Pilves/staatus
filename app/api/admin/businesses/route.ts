import type { NextRequest } from 'next/server';
import { createBusiness } from '@/lib/admin/businesses';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await createBusiness(request, body.data);
    if (!result.error) return authJson(result, 201);

    const status = {
      not_found: 404,
      unauthorized: 401,
      forbidden: 403,
      invalid_name: 400,
      invalid_subdomain: 400,
      reserved_subdomain: 400,
      subdomain_taken: 409,
    }[result.error];
    return authJson({ error: result.error }, status);
  } catch {
    logAdminFailure('businessCreate');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
