import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { approveJoinRequest, declineJoinRequest } from '@/lib/people/join-link';

type Params = { params: Promise<{ requestId: string }> };

// POST approves a join request, placing the person and mailing their
// invitation; DELETE declines it. Owner only (ADR 0060).
export async function POST(request: NextRequest, { params }: Params) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { requestId } = await params;
    const result = await approveJoinRequest(request, requestId, body.data);
    if ('employee' in result) return authJson(result, 201);
    return result.error === 'email_taken' ? authJson(result, 409) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { requestId } = await params;
    const result = await declineJoinRequest(request, requestId);
    return 'ok' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
