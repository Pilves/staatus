import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { updateCertification, removeCertification } from '@/modules/scheduling/server/certifications';
import { apiError } from '@/lib/http/owner';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ certificationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { certificationId } = await params;
    const result = await updateCertification(request, certificationId, body.data);
    return 'certification' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCertificationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ certificationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { certificationId } = await params;
    const result = await removeCertification(request, certificationId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error, 'counts' in result ? { counts: result.counts } : undefined);
  } catch {
    logAdminFailure('ownerCertificationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
