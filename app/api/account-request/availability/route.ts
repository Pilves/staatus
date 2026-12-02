import type { NextRequest } from 'next/server';
import { subdomainAvailable } from '@/lib/admin/account-requests';
import { authJson } from '@/lib/auth/http';
import { isSignupHost } from '@/lib/auth/signup-host';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';

// Runs as the visitor types (debounced), hence a larger allowance than the
// credential endpoints; the answer is only available or not, never why, so it
// cannot be used to tell reserved labels from existing tenants.
const CHECKS_PER_WINDOW = 60;

export async function GET(request: NextRequest) {
  if (!isSignupHost(request.headers.get('host'))) return authJson({ error: 'not_found' }, 404);
  const limit = checkAuthRateLimit(request, 'account-request-availability', CHECKS_PER_WINDOW);
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }
  const subdomain = request.nextUrl.searchParams.get('subdomain') ?? '';
  if (subdomain.length > 63) return authJson({ available: false });
  try {
    return authJson({ available: await subdomainAvailable(subdomain) });
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
