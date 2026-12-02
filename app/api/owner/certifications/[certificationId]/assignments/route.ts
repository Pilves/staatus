import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { listEmployeeCertifications, assignCertification } from '@/modules/scheduling/server/certifications';
import { apiError } from '@/lib/http/owner';

export async function GET(request: NextRequest, { params }: { params: Promise<{ certificationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { certificationId } = await params;
    const result = await listEmployeeCertifications(request, certificationId);
    return 'assignments' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCertificationRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ certificationId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { certificationId } = await params;
    const result = await assignCertification(request, certificationId, body.data);
    return 'assignment' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCertificationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
