import { NextResponse, type NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { logoHashMatches, readLogo } from '@/lib/branding/logo';
import { logAdminFailure } from '@/lib/logging';
import { parseHost } from '@/lib/tenant/host';
import { resolveBusinessId } from '@/lib/tenant/resolver';

/**
 * Serves one tenant's logo (§2.3). The business comes from the host and only
 * from the host: the hash in the path is a cache key, not an identifier, so no
 * host can ask for another tenant's bytes by guessing one.
 *
 * Public by design — the tenant's login page shows the logo before anyone has
 * signed in.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ hash: string }> }) {
  try {
    const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
    if (host.kind !== 'tenant') return authJson({ error: 'not_found' }, 404);
    const businessId = await resolveBusinessId(host.subdomain);
    if (!businessId) return authJson({ error: 'not_found' }, 404);

    const { hash } = await params;
    const logo = await readLogo(businessId);
    // A stale URL names bytes that no longer exist; 404 rather than serve the
    // replacement under a hash that promised to be immutable.
    if (!logo || !logoHashMatches(logo.sha256, hash)) return authJson({ error: 'not_found' }, 404);

    return new NextResponse(new Uint8Array(logo.bytes), {
      headers: {
        'Content-Type': logo.contentType,
        'Content-Length': String(logo.bytes.byteLength),
        // The path changes with the bytes, so the response never goes stale.
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    logAdminFailure('logoRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
