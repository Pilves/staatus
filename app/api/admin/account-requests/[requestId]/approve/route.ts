import type { NextRequest } from 'next/server';
import { approveAccountRequest } from '@/lib/admin/account-requests';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

export async function POST(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await approveAccountRequest(request, (await params).requestId, body.data);
    if ('business' in result) return authJson(result, 201);
    const status = {
      unauthorized: 401, forbidden: 403, not_found: 404, invalid_request: 400, already_handled: 409,
      invalid_name: 400, invalid_subdomain: 400, reserved_subdomain: 400, subdomain_taken: 409, account_ineligible: 409,
    }[result.error];
    return authJson({ error: result.error }, status);
  } catch {
    logAdminFailure('accountRequestHandle');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
