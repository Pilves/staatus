import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { clearBusinessLogo, setBusinessLogo } from '@/lib/admin/logo';
import { MAX_LOGO_BYTES } from '@/lib/branding/logo';
import { logAdminFailure } from '@/lib/logging';

const status: Record<string, number> = {
  invalid_business_id: 400,
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  not_found: 404,
  unauthorized: 401,
  forbidden: 403,
};

// Multipart framing (boundaries, headers, the filename) rides along with the
// bytes, so the declared body may legitimately exceed the image limit a little.
const MAX_BODY_BYTES = MAX_LOGO_BYTES + 4096;

export async function POST(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  // Refuse before buffering: `formData` reads the whole body into memory.
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    return authJson({ error: 'too_large' }, 413);
  }

  try {
    const { businessId } = await params;
    const form = await request.formData().catch(() => null);
    if (!form) return authJson({ error: 'invalid_request' }, 400);
    const result = await setBusinessLogo(request, businessId, form.get('logo'));
    return 'error' in result ? authJson({ error: result.error }, status[result.error]) : authJson(result);
  } catch {
    logAdminFailure('logoWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { businessId } = await params;
    const result = await clearBusinessLogo(request, businessId);
    return 'error' in result ? authJson({ error: result.error }, status[result.error]) : authJson(result);
  } catch {
    logAdminFailure('logoWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
