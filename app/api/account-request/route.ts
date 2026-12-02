import type { NextRequest } from 'next/server';
import { accountRequestInput } from '@/lib/admin/account-requests';
import { validateBusinessInput } from '@/lib/admin/input';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { isSignupHost } from '@/lib/auth/signup-host';
import { beginWorkspaceSignup } from '@/lib/auth/workspace-signup';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  if (!isSignupHost(request.headers.get('host'))) return authJson({ error: 'not_found' }, 404);

  const limit = checkAuthRateLimit(request, 'account-request');
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  const body = await readAuthJson(request);
  if ('error' in body) return body.error;
  const parsed = accountRequestInput.safeParse(body.data);
  if (!parsed.success) return authJson({ error: 'invalid_request' }, 400);
  const { business, email, subdomain, website } = parsed.data;
  // A filled honeypot gets the same answer as a real request and no row.
  if (website) return authJson({ ok: true }, 202);
  if (validateBusinessInput({ name: business, subdomain }).error) return authJson({ error: 'invalid_request' }, 400);

  const locale = parsed.data.locale ?? (request.cookies.get('locale')?.value === 'et' ? 'et' : 'en');
  try {
    const result = await beginWorkspaceSignup({ name: business, email, subdomain, locale });
    return 'error' in result ? authJson(result, 409) : authJson(result, 202);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
