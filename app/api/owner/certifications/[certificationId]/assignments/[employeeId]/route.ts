import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { unassignCertification } from '@/modules/scheduling/server/certifications';
import { apiError } from '@/lib/http/owner';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ certificationId: string; employeeId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { certificationId, employeeId } = await params;
    const result = await unassignCertification(request, certificationId, employeeId);
    return 'ok' in result ? authJson({ ok: true }) : apiError(result.error);
  } catch {
    logAdminFailure('ownerCertificationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
