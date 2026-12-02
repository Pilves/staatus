import type { NextRequest } from 'next/server';
import { updateBusiness } from '@/lib/admin/businesses';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { businessId } = await params;
    const result = await updateBusiness(request, businessId, body.data);
    if ('business' in result) return authJson(result);

    const statusMap: Record<string, number> = {
      invalid_business_id: 400,
      invalid_name: 400,
      invalid_subdomain: 400,
      reserved_subdomain: 400,
      subdomain_taken: 409,
      not_found: 404,
      unauthorized: 401,
      forbidden: 403,
    };
    const err = (result as { error: string }).error;
    return authJson({ error: err }, statusMap[err] ?? 400);
  } catch {
    logAdminFailure('businessUpdate');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
